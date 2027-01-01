import type { ImapFlow } from "imapflow";
import { assertUsable, FolderError, openFolder, pack } from "./find";

/** An old server can only clear everything that is marked as deleted. Then nobody else's marks may be in the folder. */
async function onlyOurs(client: ImapFlow, uids: number[]) {
  if (client.capabilities.has("UIDPLUS")) return;
  const marked = await client.search({ deleted: true }, { uid: true });
  assertUsable(client);
  const ours = new Set(uids);
  if (!Array.isArray(marked) || marked.some((u) => !ours.has(u))) throw new FolderError("Other messages here are marked as deleted in a mail program, and this old server would remove them too. Empty them there first.");
}

async function forGood(client: ImapFlow, uids: number[]) {
  await onlyOurs(client, uids);
  if (await client.messageDelete(pack(uids), { uid: true })) return;
  assertUsable(client);
  throw new FolderError("The server refused to delete here.");
}

async function toTrash(client: ImapFlow, uids: number[], trash: string) {
  // Without MOVE it is a copy and then a delete.
  if (!client.capabilities.has("MOVE")) await onlyOurs(client, uids);
  const moved = await client.messageMove(pack(uids), trash, { uid: true });
  if (moved) return moved.uidMap ? [...moved.uidMap.values()] : [];
  assertUsable(client);
  throw new FolderError("The server refused to move them to the trash. It may be full: empty the trash first.");
}

/** Takes these messages out of the folder that is open, and no other ones. */
export async function removeBatch(client: ImapFlow, folder: string, uids: number[], how: { forGood: boolean; trash: string | null; inTrash: boolean }) {
  // In Gmail, deleting in a folder only takes the label off. From the trash and the spam it is really gone.
  const label = client.capabilities.has("X-GM-EXT-1") && !how.inTrash;
  if (how.forGood && !label) return forGood(client, uids);
  if (!how.trash) throw new FolderError("There is no trash folder to move them to.");
  const there = await toTrash(client, uids, how.trash);
  if (!how.forGood) return;
  if (there.length < uids.length) throw new FolderError("They are in the trash, but couldn't be deleted from there.");
  await openFolder(client, how.trash, false);
  await forGood(client, there.sort((a, b) => a - b));
  await openFolder(client, folder, false);
}
