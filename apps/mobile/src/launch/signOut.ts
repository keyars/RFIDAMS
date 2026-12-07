import { signOut as callSignOut } from '../api/handheld';
import { useDevice } from '../device/deviceStore';
import { useShell } from '../state/shellStore';

/** Ends the session on the server (best effort) and here, keeping the handheld's identity. */
export async function performSignOut(): Promise<void> {
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token) await callSignOut({ server: d.server, deviceId: d.deviceId }, d.token).catch(() => {});
  await useDevice.getState().signedOut();
  useShell.getState().patch({ branchName: null, userInitials: null, unreadCount: 0, newTaskCount: 0 });
}
