import * as vscode from 'vscode';
import { describeMergeRule, MAX_APPROVALS } from '../api/mergeRule';
import { approverChoices, parsePeople } from '../config/mergeRules';
import type { Controller } from '../controller';

const COMMON_COUNTS = [1, 2, 3, 4];

async function pickApprovalCount(current: number): Promise<number | undefined> {
  const other = { label: '$(edit) Other number...', count: undefined as number | undefined };
  const picked = await vscode.window.showQuickPick(
    [
      ...COMMON_COUNTS.map((count) => ({
        label: `${count} approval${count === 1 ? '' : 's'}`,
        ...(count === current ? { description: 'current' } : {}),
        count: count as number | undefined,
      })),
      other,
    ],
    {
      title: 'Merge-ready rule (1/2): how many approvals?',
      placeHolder: 'Total approvals needed, counting the people you require in the next step',
    },
  );
  if (!picked) {
    return undefined;
  }
  if (picked.count !== undefined) {
    return picked.count;
  }
  const typed = await vscode.window.showInputBox({
    title: 'Merge-ready rule (1/2): how many approvals?',
    value: String(current),
    validateInput: (value) =>
      /^\d+$/.test(value.trim()) && Number(value) <= MAX_APPROVALS
        ? undefined
        : `Enter a whole number from 0 to ${MAX_APPROVALS}`,
  });
  return typed === undefined ? undefined : Number(typed.trim());
}

async function pickApprovers(
  controller: Controller,
  current: string[],
): Promise<string[] | undefined> {
  const typeIt = { label: '$(edit) Type a name...', identifier: undefined as string | undefined };
  const people = approverChoices(controller.engine.getKnownPeople(), current);
  const picked = await vscode.window.showQuickPick(
    [
      ...people.map((p) => ({
        label: p.label,
        ...(p.description ? { description: p.description } : {}),
        identifier: p.identifier as string | undefined,
        picked: p.picked,
      })),
      { ...typeIt, picked: false },
    ],
    {
      title: 'Merge-ready rule (2/2): who must approve?',
      placeHolder:
        people.length > 0
          ? 'Tick everyone who must have approved (none is fine); people come from your tracked pull requests'
          : 'No people seen on your pull requests yet: type a name, or confirm with none',
      canPickMany: true,
      matchOnDescription: true,
    },
  );
  if (!picked) {
    return undefined;
  }
  const names = picked.flatMap((p) => (p.identifier ? [p.identifier] : []));
  if (picked.some((p) => p.identifier === undefined)) {
    const typed = await vscode.window.showInputBox({
      title: 'Merge-ready rule (2/2): who must approve?',
      prompt:
        'Nickname, display name or account id; separate several with commas. Matched ignoring case.',
    });
    if (typed === undefined) {
      return undefined;
    }
    names.push(...typed.split(','));
  }
  return parsePeople(names);
}

/**
 * Command: choose how many approvals make my PR ready to merge and who must be among the
 * approvers. Writes the user (global) settings only; nothing is sent to Bitbucket.
 */
export async function configureMergeRules(controller: Controller): Promise<void> {
  const { mergeReady } = controller.currentSettings();
  const count = await pickApprovalCount(mergeReady.rule.minApprovals);
  if (count === undefined) {
    return;
  }
  const approvers = await pickApprovers(controller, mergeReady.rule.requiredApprovers);
  if (approvers === undefined) {
    return;
  }

  const config = vscode.workspace.getConfiguration('bitbucketPr');
  const target = vscode.ConfigurationTarget.Global;
  await config.update('mergeReady.minApprovals', count, target);
  await config.update('mergeReady.requiredApprovers', approvers, target);
  if (config.inspect('mergeReady.minOtherApprovals')?.globalValue !== undefined) {
    await config.update('mergeReady.minOtherApprovals', undefined, target); // superseded alias
  }

  const rule = describeMergeRule({ minApprovals: count, requiredApprovers: approvers, anyOf: [] });
  const notes = [
    mergeReady.enabled ? undefined : 'Merge-ready is turned off (bitbucketPr.mergeReady.enabled).',
    mergeReady.overrides.length > 0
      ? 'Per-repository rules still apply to their repositories.'
      : undefined,
  ].filter((n): n is string => n !== undefined);
  const choice = await vscode.window.showInformationMessage(
    [`Merge-ready rule saved: ${rule}.`, ...notes].join(' '),
    'Edit per-repository rules',
  );
  if (choice) {
    await vscode.commands.executeCommand(
      'workbench.action.openSettings',
      'bitbucketPr.mergeReady.rules',
    );
  }
}
