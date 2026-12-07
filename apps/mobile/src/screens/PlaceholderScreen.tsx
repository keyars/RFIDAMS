import { ScrollView } from 'react-native';
import { AppText } from '../ui/AppText';
import { Card } from '../ui/Card';
import { SectionLabel } from '../ui/SectionLabel';
import { ScreenFrame } from '../shell/ScreenFrame';
import { byId } from '../navigation/routes';
import { useTheme } from '../theme/ThemeProvider';

/** Stands in for every screen until its phase builds it. Shows which design file it will follow. */
export function PlaceholderScreen({ routeId }: { routeId: string }) {
  const { c } = useTheme();
  const def = byId.get(routeId);
  if (!def) return null;
  return (
    <ScreenFrame routeId={routeId} frame={def.frame} title={def.title} sub={`${def.id} · ${def.module}`}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <Card style={{ borderStyle: 'dashed' }}>
          <SectionLabel>{def.id}</SectionLabel>
          <AppText size={14} color={c.muted} style={{ marginTop: 4 }}>
            Not built yet. Design: docs/mobile/screenshots/{def.design}.png{def.note ? `. ${def.note}.` : '.'}
          </AppText>
        </Card>
      </ScrollView>
    </ScreenFrame>
  );
}
