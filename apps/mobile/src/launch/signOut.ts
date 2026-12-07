import { signOut as callSignOut } from '../api/handheld';
import { useDevice } from '../device/deviceStore';
import { useShell } from '../state/shellStore';

/** Ends the session on the server (best effort) and here, keeping the handheld's identity. */
export async function performSignOut(): Promise<void> {
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token) await callSignOut({ server: d.server, deviceId: d.deviceId }, d.token).catch(() => {});
  await useDevice.getState().signedOut();
  // My audits belongs to the person, not the handheld: the next person must not see it before their own sync
  await import('../data/db/open').then(async ({ openDb }) => (await openDb()).run('DELETE FROM my_audits')).catch(() => {});
  useShell.getState().patch({ branchName: null, userInitials: null, unreadCount: 0, newTaskCount: 0 });
}
