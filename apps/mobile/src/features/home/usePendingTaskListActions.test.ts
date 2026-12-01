import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import type { PendingDraftTask } from "../../state/pending-new-tasks-model";

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  clear: vi.fn(),
  readDraft: vi.fn(),
  close: vi.fn(),
}));

vi.mock("gt-react-native", async (original) => {
  const gt = await original<typeof import("gt-react-native")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("react", () => ({ useCallback: (callback: unknown) => callback }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../state/terminal", () => ({ terminalEnvironment: { close: "close" } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.close }));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: mocks.readDraft,
  clearComposerDraftContent: mocks.clear,
}));
vi.mock("../../state/thread-outbox-removal", () => ({ removeThreadOutboxMessage: vi.fn() }));
vi.mock("../../state/use-thread-outbox", () => ({}));

import { usePendingTaskListActions } from "./usePendingTaskListActions";

function setup(hasLiveTerminal: boolean) {
  vi.resetAllMocks();
  const project = {
    environmentId: EnvironmentId.make("environment"),
    projectId: ProjectId.make("project"),
    terminalThreadId: ThreadId.make("draft-terminal"),
    createdAt: "2026-01-01T00:00:00Z",
  };
  const draft = { text: "My task", attachments: [], project };
  const task: PendingDraftTask = {
    kind: "draft",
    key: "draft-task:new-task:draft",
    draftKey: "new-task:draft",
    environmentId: project.environmentId,
    projectId: project.projectId,
    createdAt: project.createdAt,
    title: draft.text,
    projectTitle: undefined,
    projectCwd: undefined,
    draft,
    hasLiveTerminal,
  };
  mocks.readDraft.mockReturnValue(draft);
  mocks.close.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("Connection lost"))));
  usePendingTaskListActions(vi.fn()).confirmDeletePendingTask(task);
  return task;
}

async function selectAction(label: string) {
  const actions = mocks.alert.mock.lastCall?.[2] as
    | { text: string; onPress?: () => unknown }[]
    | undefined;
  const action = actions?.find((action) => action.text === label);
  expect(action?.onPress).toBeTypeOf("function");
  await action?.onPress?.();
}

it("discards a draft with only a reserved terminal ID without contacting the server", async () => {
  const task = setup(false);
  await selectAction("Discard");
  expect(mocks.close).not.toHaveBeenCalled();
  expect(mocks.clear).toHaveBeenCalledWith(task.draftKey, expect.any(Object));
});

it("offers to discard a draft when its live terminal could not be closed", async () => {
  const task = setup(true);
  await selectAction("Discard");
  expect(mocks.close).toHaveBeenCalledWith({
    environmentId: task.environmentId,
    input: { threadId: task.draft.project?.terminalThreadId, deleteHistory: true },
  });
  expect(mocks.clear).not.toHaveBeenCalled();
  await selectAction("Discard anyway");
  expect(mocks.clear).toHaveBeenCalledWith(task.draftKey, expect.any(Object));
});

it("clears the draft after closing its live terminal", async () => {
  const task = setup(true);
  mocks.close.mockResolvedValue(AsyncResult.success(undefined));
  await selectAction("Discard");
  expect(mocks.clear).toHaveBeenCalledWith(task.draftKey, expect.any(Object));
  expect(mocks.alert).toHaveBeenCalledTimes(1);
});
