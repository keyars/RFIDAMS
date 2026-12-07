import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { requireScanner } from '../../reader';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { startRunFromJob, startRunFromScope } from '../../tagging/api';
import type { TagMethod } from '../../tagging/run';
import type { ScopeKind } from '../../tagging/store';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';
import { StepBar } from './TA01TagScope';

interface ScopeParam {
  kind: ScopeKind;
  id: string;
  label: string;
  need: number;
  total: number;
  batchCode?: string | null;
}

/** TA-02: choose how to tag (bind pre-printed label, guided queue, or QR + tag). Never writes or locks tags. */
export function TA02TagMethod() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { jobId?: string; jobLabel?: string; jobDue?: string | null; batchCode?: string | null; scope?: ScopeParam };
  const branchId = useDevice((s) => s.workingBranch?.id ?? '');

  const batchCode = params.batchCode ?? params.scope?.batchCode ?? null;
  const hasPrintedLabels = Boolean(batchCode || params.scope?.kind === 'print_batch');
  const [method, setMethod] = useState<TagMethod>(hasPrintedLabels ? 'batch_confirm' : 'guided_queue');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMethod(hasPrintedLabels ? 'batch_confirm' : 'guided_queue');
  }, [hasPrintedLabels]);

  const titleSub = params.jobId
    ? `Task · ${params.jobLabel ?? 'Tagging job'}${params.jobDue ? ` · due ${params.jobDue}` : ''}`
    : params.scope
      ? `${params.scope.need.toLocaleString()} assets · ${params.scope.label}`
      : 'Choose how to tag';

  const start = async () => {
    // On iOS / non-scanner devices, show the standard alert before starting unless in dev preview
    if (!__DEV__ && !requireScanner()) return;
    setBusy(true);
    setError(null);
    try {
      const db = await openDb();
      const res = params.jobId
        ? await startRunFromJob(db, branchId, params.jobId, method)
        : params.scope
          ? await startRunFromScope(db, branchId, params.scope, method)
          : null;
      if (!res) throw new Error('Choose what to tag first.');
      nav.replace('SC-04', { runId: res.run.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start tagging.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenFrame routeId="TA-02" frame="inner" title="How to tag" sub={titleSub}>
      <StepBar step={2} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <SectionLabel>CHOOSE ONE METHOD</SectionLabel>

        {hasPrintedLabels ? (
          <RadioOption
            label={`Bind a pre-printed label${batchCode ? ` · Fits ${batchCode}` : ''}`}
            sub="Pull the trigger on each printed label. Its planned EPC matches the asset automatically."
            selected={method === 'batch_confirm'}
            onPress={() => setMethod('batch_confirm')}
          />
        ) : null}

        <RadioOption
          label="Read a new tag for each asset"
          sub="Walk the list in order. Hold one new tag on the reader and pull the trigger."
          selected={method === 'guided_queue'}
          onPress={() => setMethod('guided_queue')}
        />

        <RadioOption
          label="Scan the asset QR, then the tag"
          sub="Pick any asset in any order by scanning its QR or barcode, then read the tag."
          selected={method === 'scan_to_bind'}
          onPress={() => setMethod('scan_to_bind')}
        />

        {error ? (
          <AppText accessibilityRole="alert" size={14} weight={700} color={c.dangerText}>
            {error}
          </AppText>
        ) : null}
      </ScrollView>

      <PinnedFooter>
        <Button label={busy ? 'Preparing list…' : 'Start tagging'} busy={busy} onPress={() => void start()} />
      </PinnedFooter>
    </ScreenFrame>
  );
}
