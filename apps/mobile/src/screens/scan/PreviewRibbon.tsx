import { Pressable, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { AppText } from '../../ui/AppText';
import { usePreview } from '../../scan/previewStore';

/** Shown only while the development-only example audit is open, so nobody mistakes it for real data. */
export function PreviewRibbon() {
  const active = usePreview((s) => s.active);
  const nav = useNavigation<any>();
  if (!active) return null;
  return (
    <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#7C3AED', paddingHorizontal: 14, paddingVertical: 6 }}>
      <AppText size={13} weight={800} color="#FFFFFF">PREVIEW · example data</AppText>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={() => { void import('../../scan/example').then((m) => m.closeExample()); nav.navigate('DEV'); }}><AppText size={13} weight={800} color="#FFFFFF">Exit preview</AppText></Pressable>
    </View>
  );
}
