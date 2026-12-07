import type { GuestParticipant, ThreadGuestMessage } from "@t3tools/contracts/guestShare";
import type { GuestShareView, GuestThreadModel } from "@t3tools/contracts/guestStream";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";

/** The thread's model as the owner's composer labels it, from the configured providers. */
export function guestThreadModel(
  selection: OrchestrationV2AppThread["modelSelection"],
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>,
): GuestThreadModel {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  return {
    driver: provider?.driver ?? null,
    name: model?.name ?? selection.model,
    ...(model?.shortName === undefined ? {} : { shortName: model.shortName }),
    ...(model?.subProvider === undefined ? {} : { subProvider: model.subProvider }),
  };
}

export const isGuestMessageBy = (
  message: ThreadGuestMessage,
  guest: GuestParticipant | undefined,
): boolean => message.guest?.id === guest?.id;

export function guestShareView(
  thread: OrchestrationV2AppThread,
  model: GuestThreadModel,
  guest: GuestParticipant | undefined,
): GuestShareView | null {
  const share = thread.guestShare;
  const guestName = guest?.name ?? share?.guestName;
  if (!share || guestName == null) return null;
  return {
    shareId: share.id,
    title: thread.title,
    guestName,
    expiresAt: share.expiresAt,
    messages: share.messages.filter((message) => isGuestMessageBy(message, guest)),
    model,
  };
}
