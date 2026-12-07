import { ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useDevice } from '../../device/deviceStore';
import { initialsOf } from '../../device/names';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useSync } from '../../sync/syncStore';
import { useTheme } from '../../theme/ThemeProvider';
import { tokens } from '../../theme/tokens';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { SectionLabel } from '../../ui/SectionLabel';

const PERM_LABELS: Array<{ key: string; label: string }> = [
  { key: 'audit.execute_handheld', label: 'Run audits' },
  { key: 'tag.bind_handheld', label: 'Assign tags' },
  { key: 'asset.move', label: 'Move assets' },
  { key: 'checkout.execute', label: 'Check out / in' },
  { key: 'transfer.execute', label: 'Transfers' },
  { key: 'asset.read', label: 'View inventory' },
  { key: 'report.read', label: 'View reports' },
];

export function MO02Profile() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const user = useDevice((s) => s.user);
  const workingBranch = useDevice((s) => s.workingBranch);
  const lastLoginId = useDevice((s) => s.lastLoginId);
  const company = useSync((s) => s.settings?.company);
  const perms = user?.permissions ?? [];
  const profileColor = (tokens.type_color.profile as unknown as [string, string, string])[0];

  const granted = PERM_LABELS.filter((p) => perms.includes(p.key));

  return (
    <ScreenFrame routeId="MO-02" frame="inner" title="Profile" sub={company?.name ?? 'My account'}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {/* Identity Hero */}
        <Card style={{ alignItems: 'center', gap: 8, paddingVertical: 20 }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: profileColor, alignItems: 'center', justifyContent: 'center' }}>
            <AppText head weight={800} size={26} color="#FFFFFF">{initialsOf(user?.name ?? '')}</AppText>
          </View>
          <AppText head weight={800} size={20}>{user?.name ?? 'Signed-in user'}</AppText>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
            {user?.role ? <Chip label={user.role} tone="primary" /> : null}
            {lastLoginId ? <Chip label={lastLoginId} tone="neutral" /> : null}
          </View>
          {company?.name ? <AppText size={13} color={c.muted}>{company.name}</AppText> : null}
        </Card>

        {/* Working Branch */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Working branch</SectionLabel>
          <Card style={{ gap: 10 }}>
            <View>
              <AppText size={16} weight={800}>{workingBranch?.name ?? 'No branch selected'}</AppText>
              <AppText size={13} color={c.muted}>
                All inventory, audits, and tasks on this handheld belong to this branch.
              </AppText>
            </View>
            <Button label="Switch working branch" kind="secondary" onPress={() => nav.navigate('S-06')} tall={false} />
          </Card>
        </View>

        {/* Permissions */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Handheld permissions</SectionLabel>
          <Card style={{ gap: 8 }}>
            {granted.length === 0 ? (
              <AppText size={13} color={c.muted}>{perms.length} permissions active for your role.</AppText>
            ) : (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {granted.map((p) => <Chip key={p.key} label={p.label} tone="success" />)}
              </View>
            )}
          </Card>
        </View>

        {/* Security */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Security</SectionLabel>
          <Card style={{ gap: 10 }}>
            <Button label="Change PIN" kind="secondary" onPress={() => nav.navigate('S-05')} tall={false} />
            <Button label="Lock or sign out" kind="dangerSoft" onPress={() => nav.navigate('MO-06')} tall={false} />
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
