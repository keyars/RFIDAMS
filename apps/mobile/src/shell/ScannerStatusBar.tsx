import { Pressable, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { AppText } from '../ui/AppText';
import { Icon } from '../ui/Icon';
import { barState, type BarState } from './banners';
import type { ReaderStatus } from '../reader/types';

type Look = { bg: string; dot: string; subColor: string; barColor: string; btn: string; btnBg: string; btnFg: string };
const look: Record<BarState, Look> = {
  connected: { bg: '#0B1B3F', dot: '#22C55E', subColor: '#A9B6D3', barColor: '#22C55E', btn: 'Scan', btnBg: '#FACC15', btnFg: '#0B1B3F' },
  reading: { bg: '#0B1B3F', dot: '#22C55E', subColor: '#86EFAC', barColor: '#22C55E', btn: 'Stop', btnBg: '#FFFFFF', btnFg: '#0B1B3F' },
  batteryLow: { bg: '#0B1B3F', dot: '#22C55E', subColor: '#FCD34D', barColor: '#FACC15', btn: 'Scan', btnBg: '#FACC15', btnFg: '#0B1B3F' },
  batteryCritical: { bg: '#7A1F1F', dot: '#FCA5A5', subColor: '#FECACA', barColor: '#F87171', btn: 'Scan', btnBg: '#FFFFFF', btnFg: '#7A1F1F' },
  notConnected: { bg: '#B42318', dot: '#FCA5A5', subColor: '#FECACA', barColor: '#FFFFFF', btn: 'Reconnect', btnBg: '#FFFFFF', btnFg: '#B42318' },
  tooHot: { bg: '#8A4B00', dot: '#FCD34D', subColor: '#FDE68A', barColor: '#FFFFFF', btn: 'Help', btnBg: '#FFFFFF', btnFg: '#8A4B00' },
};

type Props = { status: ReaderStatus; integrated: boolean; onPanel: () => void; onAction: (s: BarState) => void };

/** SD-01: the dark scanner bar. Wording follows the designs; numbers come from the reader. */
export function ScannerStatusBar({ status, integrated, onPanel, onAction }: Props) {
  const st = barState(status);
  const l = look[st];
  const tempText = status.tempC !== undefined ? ` · ${Math.round(status.tempC)} °C` : '';
  const text: Record<BarState, [string, string]> = {
    connected: [
      status.charging ? 'Connected · Charging' : 'Connected',
      [status.modelLabel, status.modeLabel ? `${status.modeLabel} mode` : null].filter(Boolean).join(' · '),
    ],
    reading: [`Reading · ${status.readingTags ?? 0} tags`, 'Release the trigger to stop'],
    batteryLow: ['Connected', 'Battery low'],
    batteryCritical: ['Charge now', 'Scanning stops when the battery is nearly empty'],
    notConnected: ['Not connected', integrated ? 'Scan actions are off' : 'No scanner integrated'],
    tooHot: [`Paused${tempText}`, 'Cooling down, resumes by itself'],
  };
  const [title, sub] = text[st];
  const pct = status.batteryPct;
  const fill = pct === null ? 0 : Math.max(0, Math.min(1, pct / 100)) * 11.5;
  return (
    <View style={{ minHeight: 52, paddingLeft: 12, paddingRight: 8, backgroundColor: l.bg, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Pressable onPress={onPanel} accessibilityRole="button" accessibilityLabel={`Scanner ${title}. Open scanner panel`} style={{ flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 30, height: 30, borderRadius: 9, backgroundColor: '#13285A', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={st === 'notConnected' ? 'readerOff' : 'reader'} size={17} color="#FFFFFF" />
          <View style={{ position: 'absolute', right: -2, bottom: -2, width: 10, height: 10, borderRadius: 5, backgroundColor: l.dot, borderWidth: 1.5, borderColor: l.bg }} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText size={14} weight={700} color="#FFFFFF" numberOfLines={1}>{title}</AppText>
          {sub ? <AppText size={12} color={l.subColor} numberOfLines={1}>{sub}</AppText> : null}
        </View>
        {pct !== null ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Svg width={24} height={14} viewBox="0 0 24 14">
              <Rect x={1} y={1} width={19} height={12} rx={3} fill="none" stroke="#FFFFFF" strokeWidth={1.6} />
              <Rect x={3} y={3} width={Math.max(fill, 0.5)} height={8} rx={1.5} fill={l.barColor} />
              <Rect x={21} y={4.5} width={2} height={5} rx={1} fill="#FFFFFF" />
            </Svg>
            <AppText size={14} weight={700} color="#FFFFFF">{status.charging ? `⚡ ${Math.round(pct)}%` : `${Math.round(pct)}%`}</AppText>
          </View>
        ) : null}
      </Pressable>
      <Pressable onPress={() => onAction(st)} accessibilityRole="button" accessibilityLabel={l.btn}
        style={{ height: 40, minWidth: 48, paddingHorizontal: 12, borderRadius: 12, backgroundColor: l.btnBg, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {l.btn === 'Scan' ? <Icon name="scan" size={16} color={l.btnFg} strokeWidth={2.4} /> : null}
        <AppText size={14} weight={800} color={l.btnFg}>{l.btn}</AppText>
      </Pressable>
    </View>
  );
}
