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

  it('declares claude.alreadyOpenDelivery as a machine-scoped mention|paste|clipboard setting defaulting to mention', () => {
    const prop =
      manifest.contributes.configuration.properties['bitbucketPr.claude.alreadyOpenDelivery'];
    expect(prop).toMatchObject({
      type: 'string',
      enum: ['mention', 'paste', 'clipboard'],
      default: 'mention',
      scope: 'machine',
    });
    expect(String(prop?.['markdownDescription'])).toContain('never submitted');
    expect(read('src/config/settings.ts')).toContain("'claude.alreadyOpenDelivery'");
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

  it('documents that an approval always turns the dot green in the README', () => {
    const readme = read('README.md').replace(/\s+/g, ' ');
    expect(readme).toContain('Green dot - you approved; 2 unread comments not counted');
    expect(readme).toContain('the dot is always green');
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

  it('offers the attach-to-Claude commands in the palette (except the node-only detach), inline and in menus', () => {
    const menus = manifest.contributes.menus;
    const commands = [
      'bitbucket-pr.attachComment',
      'bitbucket-pr.detachComment',
      'bitbucket-pr.attachAllUnresolved',
      'bitbucket-pr.clearAttachments',
      'bitbucket-pr.sendAttachedToClaude',
      'bitbucket-pr.copyAttachedPrompt',
    ];
    for (const id of commands) {
      expect(declared).toContain(id);
      expect(manifest.contributes.commands.find((c) => c.command === id)).toMatchObject({
        category: 'Bitbucket PR',
      });
    }
    const palette = (id: string) => menus['commandPalette']?.find((e) => e.command === id);
    expect(palette('bitbucket-pr.detachComment')?.when).toBe('false');
    for (const id of commands.filter((c) => c !== 'bitbucket-pr.detachComment')) {
      expect(palette(id)?.when).not.toBe('false');
    }
    const inline = (id: string) =>
      menus['view/item/context']?.filter((e) => e.command === id && e.group?.startsWith('inline'));
    expect(inline('bitbucket-pr.attachComment')?.map((e) => e.when)).toEqual([
      'view == bitbucketPr.pullRequests && viewItem == thread',
    ]);
    expect(inline('bitbucket-pr.detachComment')?.map((e) => e.when)).toEqual([
      'view == bitbucketPr.pullRequests && viewItem == threadAttached',
    ]);
    expect(inline('bitbucket-pr.sendAttachedToClaude')).toHaveLength(1);
    expect(
      menus['view/item/context']?.filter((e) => e.command === 'bitbucket-pr.copyAttachedPrompt'),
    ).toEqual([
      {
        command: 'bitbucket-pr.copyAttachedPrompt',
        when: 'view == bitbucketPr.pullRequests && viewItem =~ /^pr/',
        group: 'attachments@4',
      },
    ]);
    const attachmentSlots = (menus['view/item/context'] ?? [])
      .filter((e) => e.group?.startsWith('attachments@') && e.when?.includes('viewItem =~ /^pr'))
      .map((e) => e.group);
    expect(new Set(attachmentSlots).size).toBe(attachmentSlots.length);
    // inline buttons of one node type must not share a slot
    const slots = (menus['view/item/context'] ?? [])
      .filter((e) => e.group?.startsWith('inline@'))
      .map((e) => `${e.group}`);
    expect(slots.filter((g) => g === 'inline@2')).toHaveLength(1);
    expect(slots.filter((g) => g === 'inline@3')).toHaveLength(1);
  });

  it('declares clearAttachmentsAfterSend (default true), reads it, and documents attachments in the README', () => {
    expect(
      manifest.contributes.configuration.properties['bitbucketPr.claude.clearAttachmentsAfterSend'],
    ).toMatchObject({ type: 'boolean', default: true });
    expect(read('src/config/settings.ts')).toContain("'claude.clearAttachmentsAfterSend'");
    const readme = read('README.md');
    for (const text of [
      'Attach Comment to Claude',
      'Send Attached Comments to Claude',
      'Attach All Unresolved Comments to Claude',
      'Clear Attached Comments',
      'Copy Attached Comments Prompt',
      'bitbucketPr.claude.clearAttachmentsAfterSend',
      'bitbucketPr.claude.alreadyOpenDelivery',
      'already open',
    ]) {
      expect(readme).toContain(text);
    }
  });

  it('offers "Start New Claude Session" in the palette, the PR context menu and inline on unlinked PRs only', () => {
    const id = 'bitbucket-pr.startNewSession';
    expect(manifest.contributes.commands.find((c) => c.command === id)).toMatchObject({
      title: 'Start New Claude Session',
      category: 'Bitbucket PR',
    });
    const menus = manifest.contributes.menus;
    const palette = menus['commandPalette']?.find((e) => e.command === id);
    expect(palette?.when).toBe('bitbucketPr.signedIn');
    const entries = (menus['view/item/context'] ?? []).filter((e) => e.command === id);
    const inline = entries.filter((e) => e.group?.startsWith('inline'));
    expect(inline).toHaveLength(1);
    // pr and prAttached only: a PR with a link ("...Linked...") does not get the button
    expect(inline[0]?.when).toContain('viewItem =~ /^pr(Attached)?$/');
    const regex = /^pr(Attached)?$/;
    for (const value of ['pr', 'prAttached']) expect(regex.test(value)).toBe(true);
    for (const value of ['prLinked', 'prLinkedAttached', 'thread', 'reply']) {
      expect(regex.test(value)).toBe(false);
    }
    const context = entries.filter((e) => !e.group?.startsWith('inline'));
    expect(context).toHaveLength(1);
    expect(context[0]?.when).toContain('viewItem =~ /^pr/');
    // inline buttons of one node type must not share a slot
    const slots = (menus['view/item/context'] ?? [])
      .filter((e) => e.group?.startsWith('inline@') && e.when?.includes('viewItem =~ /^pr'))
      .map((e) => e.group);
    expect(new Set(slots).size).toBe(slots.length);
  });

  it('declares newSessionAutoLink (default true), reads it, and offers the new-session choices in the code paths', () => {
    expect(
      manifest.contributes.configuration.properties['bitbucketPr.claude.newSessionAutoLink'],
    ).toMatchObject({ type: 'boolean', default: true });
    expect(read('src/config/settings.ts')).toContain("'claude.newSessionAutoLink'");
    expect(read('src/commands/sessionPicker.ts')).toContain(
      '$(add) Start a new Claude session for this PR',
    );
    for (const file of ['src/commands/session.ts', 'src/commands/attachments.ts']) {
      const source = read(file);
      expect(source).toContain('LINK_EXISTING');
      expect(source).toContain('START_NEW');
    }
  });

  it('documents starting a new Claude session in the README', () => {
    const readme = read('README.md').replace(/\s+/g, ' ');
    for (const text of [
      'Start New Claude Session',
      'Start a new Claude session for this PR',
      'bitbucketPr.claude.newSessionAutoLink',
      '--session-id',
      'Link this session',
      'never submitted',
    ]) {
      expect(readme).toContain(text);
    }
  });

  it('points main at the bundled output', () => {
    expect(manifest.main).toBe('./dist/extension.js');
  });
});
