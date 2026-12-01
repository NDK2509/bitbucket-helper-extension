import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
const manifest = JSON.parse(read('package.json')) as {
  contributes: {
    commands: { command: string; title?: string }[];
    menus: Record<string, { command: string; when?: string; group?: string }[]>;
    viewsWelcome: { contents: string; when: string }[];
    colors: { id: string; defaults: { dark: string } }[];
    configuration: { properties: Record<string, Record<string, unknown>> };
  };
  capabilities: { untrustedWorkspaces: { restrictedConfigurations: string[] } };
  main: string;
};

describe('package.json manifest consistency', () => {
  const declared = manifest.contributes.commands.map((c) => c.command);

  it('uses the bitbucket-pr.* prefix for every command', () => {
    for (const id of declared) {
      expect(id).toMatch(/^bitbucket-pr\./);
    }
  });

  it('registers exactly the declared commands', () => {
    const registered = [...read('src/commands/index.ts').matchAll(/register\(\s*'([^']+)'/g)].map(
      (m) => m[1],
    );
    expect([...registered].sort()).toEqual([...declared].sort());
  });

  it('only references declared commands in menus and welcome content', () => {
    for (const entries of Object.values(manifest.contributes.menus)) {
      for (const entry of entries) {
        expect(declared).toContain(entry.command);
      }
    }
    for (const welcome of manifest.contributes.viewsWelcome) {
      for (const m of welcome.contents.matchAll(/\(command:([^)]+)\)/g)) {
        expect(declared).toContain(m[1]);
      }
    }
  });

  it('declares every setting the code reads, all under bitbucketPr.*', () => {
    const props = Object.keys(manifest.contributes.configuration.properties);
    for (const key of props) {
      expect(key).toMatch(/^bitbucketPr\./);
    }
    const used = [
      ...read('src/config/settings.ts').matchAll(/config\.get(?:<[^>]*>)?\(\s*'([^']+)'/g),
    ].map((m) => `bitbucketPr.${m[1]}`);
    expect(used.length).toBeGreaterThan(5);
    for (const key of used) {
      expect(props).toContain(key);
    }
  });

  it('sets every context key used in when clauses', () => {
    const whens = [
      ...manifest.contributes.viewsWelcome.map((w) => w.when),
      ...Object.values(manifest.contributes.menus).flatMap((m) => m.map((e) => e.when ?? '')),
    ].join(' ');
    const used = new Set([...whens.matchAll(/bitbucketPr\.\w+/g)].map((m) => m[0]));
    const controller = read('src/controller.ts');
    for (const key of used) {
      if (key === 'bitbucketPr.pullRequests') continue; // view id, not a context key
      expect(controller).toContain(`'${key}'`);
    }
  });

  it('declares the discovery settings with the documented defaults', () => {
    const props = manifest.contributes.configuration.properties;
    expect(props['bitbucketPr.discovery.mode']).toMatchObject({
      enum: ['explicit', 'auto', 'both'],
      default: 'both',
    });
    expect(props['bitbucketPr.discovery.includeWorkspaces']).toMatchObject({ default: [] });
    expect(props['bitbucketPr.discovery.excludeWorkspaces']).toMatchObject({ default: [] });
    expect(props['bitbucketPr.discovery.repoListTtlHours']).toMatchObject({ default: 24 });
  });

  it('restricts every setting that widens or narrows what is polled in untrusted workspaces', () => {
    const restricted = manifest.capabilities.untrustedWorkspaces.restrictedConfigurations;
    for (const key of [
      'bitbucketPr.repositories',
      'bitbucketPr.discovery.mode',
      'bitbucketPr.discovery.includeWorkspaces',
      'bitbucketPr.discovery.excludeWorkspaces',
    ]) {
      expect(restricted).toContain(key);
    }
  });

  it('exposes the rescan command in the palette and the view menu', () => {
    expect(declared).toContain('bitbucket-pr.discovery.rescan');
    const menus = manifest.contributes.menus;
    for (const menu of ['commandPalette', 'view/title']) {
      expect(menus[menu]?.some((e) => e.command === 'bitbucket-pr.discovery.rescan')).toBe(true);
    }
  });

  it('keys the "no repositories" welcome states on sources, not on the explicit list alone', () => {
    const whens = manifest.contributes.viewsWelcome.map((w) => w.when).join(' ');
    expect(whens).toContain('bitbucketPr.hasSources');
    expect(whens).not.toContain('bitbucketPr.hasRepositories');
  });

  it('names the discovery scope in sign-in guidance', () => {
    const signedOut = manifest.contributes.viewsWelcome.find(
      (w) => w.when === '!bitbucketPr.signedIn',
    );
    expect(signedOut?.contents).toContain('read:workspace:bitbucket');
    expect(read('src/commands/auth.ts')).toContain('read:workspace:bitbucket');
  });

  it('offers "Link to Claude Session" inline on PR nodes only, and from the palette', () => {
    const menus = manifest.contributes.menus;
    const inline = menus['view/item/context']?.find(
      (e) => e.command === 'bitbucket-pr.linkSession' && e.group === 'inline@0',
    );
    expect(inline?.when).toContain('viewItem =~ /^pr/');
    expect(inline?.when).not.toContain('thread');
    const palette = menus['commandPalette']?.find((e) => e.command === 'bitbucket-pr.linkSession');
    expect(palette).toBeUndefined(); // not hidden: reachable from the command palette
    const command = manifest.contributes.commands.find(
      (c) => c.command === 'bitbucket-pr.linkSession',
    );
    expect(command).toMatchObject({ title: 'Link to Claude Session...' });
    expect(declared).toContain('bitbucket-pr.unlinkSession');
  });

  it('declares the session list limit with bounds and reads it in settings', () => {
    const prop =
      manifest.contributes.configuration.properties['bitbucketPr.claude.sessionListLimit'];
    expect(prop).toMatchObject({ type: 'number', default: 200, minimum: 10, maximum: 2000 });
    expect(read('src/config/settings.ts')).toContain("'claude.sessionListLimit'");
  });

  it('declares claude.openIn as a machine-scoped auto|extension|terminal setting and reads it', () => {
    const prop = manifest.contributes.configuration.properties['bitbucketPr.claude.openIn'];
    expect(prop).toMatchObject({
      type: 'string',
      enum: ['auto', 'extension', 'terminal'],
      default: 'auto',
      scope: 'machine',
    });
    expect(read('src/config/settings.ts')).toContain("'claude.openIn'");
  });

  it('declares the status dot and merge-ready settings with their defaults and reads them', () => {
    const props = manifest.contributes.configuration.properties;
    expect(props['bitbucketPr.statusDots.enabled']).toMatchObject({
      type: 'boolean',
      default: true,
    });
    expect(props['bitbucketPr.statusDots.style']).toMatchObject({
      enum: ['dot', 'shape'],
      default: 'dot',
    });
    expect(props['bitbucketPr.statusDots.reviewRefreshMinutes']).toMatchObject({
      default: 10,
      minimum: 2,
    });
    expect(props['bitbucketPr.mergeReady.enabled']).toMatchObject({ default: true });
    expect(props['bitbucketPr.mergeReady.requiredApprovers']).toMatchObject({
      type: 'array',
      default: ['Rikai.Thoan'],
      scope: 'application', // user settings only: a workspace cannot name who must approve
    });
    expect(props['bitbucketPr.mergeReady.minApprovals']).toMatchObject({
      type: 'number',
      default: 2,
      minimum: 0,
      maximum: 20,
      scope: 'application',
    });
    expect(props['bitbucketPr.mergeReady.minOtherApprovals']).toMatchObject({
      type: 'number',
      default: 1,
      minimum: 0,
    });
    expect(props['bitbucketPr.mergeReady.minOtherApprovals']?.['deprecationMessage']).toContain(
      'minApprovals',
    );
    expect(props['bitbucketPr.mergeReady.notify']).toMatchObject({
      type: 'boolean',
      default: true,
    });
    expect(props['bitbucketPr.mergeReady.rules']).toMatchObject({
      type: 'array',
      default: [],
      scope: 'application',
      items: {
        type: 'object',
        required: ['repo'],
        properties: {
          repo: { type: 'string' },
          minApprovals: { type: 'number' },
          requiredApprovers: { type: 'array' },
          anyOf: { type: 'array' },
        },
      },
    });
    expect(props['bitbucketPr.mergeReady.requiredOnlyWhenReviewer']).toMatchObject({
      default: false,
    });
    expect(props['bitbucketPr.mergeReady.refreshMinutes']).toMatchObject({
      default: 10,
      minimum: 2,
    });
    const settings = read('src/config/settings.ts');
    for (const key of [
      'statusDots.enabled',
      'statusDots.style',
      'statusDots.reviewRefreshMinutes',
      'mergeReady.enabled',
      'mergeReady.requiredApprovers',
      'mergeReady.minApprovals',
      'mergeReady.minOtherApprovals',
      'mergeReady.rules',
      'mergeReady.notify',
      'mergeReady.requiredOnlyWhenReviewer',
      'mergeReady.refreshMinutes',
    ]) {
      expect(settings).toContain(`'${key}'`);
    }
  });

  it('contributes the three status dot colours, defaulting to the charts palette', () => {
    const colors = manifest.contributes.colors;
    expect(colors.map((c) => c.id).sort()).toEqual([
      'bitbucketPr.statusDot.green',
      'bitbucketPr.statusDot.red',
      'bitbucketPr.statusDot.yellow',
    ]);
    for (const color of colors) {
      const name = color.id.split('.').pop();
      expect(color.defaults.dark).toBe(`charts.${name}`);
    }
    const provider = read('src/views/prTreeProvider.ts');
    for (const id of colors.map((c) => c.id)) {
      expect(provider).toContain(`'${id}'`);
    }
    expect(provider).toContain("'circle-filled'");
    expect(provider).toContain('accessibilityInformation');
  });

  it('documents the dots, the merge-ready rule and their request cost in the README', () => {
    const readme = read('README.md');
    for (const colour of ['red', 'yellow', 'green']) {
      expect(readme.toLowerCase()).toContain(`${colour} dot`);
    }
    for (const key of [
      'bitbucketPr.mergeReady.requiredApprovers',
      'bitbucketPr.mergeReady.minApprovals',
      'bitbucketPr.mergeReady.minOtherApprovals',
      'bitbucketPr.mergeReady.rules',
      'bitbucketPr.mergeReady.notify',
      'bitbucket-pr.configureMergeRules',
      'bitbucketPr.statusDots.enabled',
    ]) {
      expect(readme).toContain(key);
    }
    expect(readme).toContain('mergeability/checks');
  });

  it('offers the merge-rule editor from the palette and the view title menu', () => {
    const command = manifest.contributes.commands.find(
      (c) => c.command === 'bitbucket-pr.configureMergeRules',
    );
    expect(command).toMatchObject({
      title: 'Configure Merge-Ready Rules',
      category: 'Bitbucket PR',
    });
    const menus = manifest.contributes.menus;
    expect(menus['view/title']?.some((e) => e.command === 'bitbucket-pr.configureMergeRules')).toBe(
      true,
    );
    // Not hidden from the palette: it works without a polled PR.
    expect(
      menus['commandPalette']?.some((e) => e.command === 'bitbucket-pr.configureMergeRules'),
    ).toBe(false);
  });

  it('lets only the tooltip command and the rule-warning row open the rule editor', () => {
    expect(read('src/views/prTreeProvider.ts')).toContain('enabledCommands: [command.commandId]');
    expect(read('src/views/treeModel.ts')).toContain("'bitbucket-pr.configureMergeRules'");
  });

  it('points main at the bundled output', () => {
    expect(manifest.main).toBe('./dist/extension.js');
  });
});
