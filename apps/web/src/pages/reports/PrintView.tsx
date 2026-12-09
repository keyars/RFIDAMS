import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, fetchExportBlob } from './reportsApi';

/**
 * Generates the exact same executive PDF as "Export PDF" (including Adeeb Group branding,
 * charts, KPI cards, and any uploaded Company PDF Template) and opens it ready to print.
 */
export function PrintView() {
  const { key = '' } = useParams<{ key: string }>();
  const [params] = useSearchParams();
  const query = params.toString();

  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>('report.pdf');
  const [status, setStatus] = useState<string>('Generating executive PDF for printing…');
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const printedRef = useRef(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    printedRef.current = false;

    async function generate() {
      setError(null);
      setPdfUrl(null);
      setStatus('Generating executive PDF for printing…');

      const filters: Record<string, string> = {};
      new URLSearchParams(query).forEach((v, k) => {
        if (v) filters[k] = v;
      });

      const out = await api<{ id: string; status: 'completed' | 'queued' | 'failed'; error?: string }>(
        `/api/reports/${encodeURIComponent(key)}/export`,
        'POST',
        { format: 'pdf', includeChart: true, includeRows: true, filters },
      );
      if (!active) return;
      if (out.status === 'failed') {
        throw new Error(out.error ?? 'Could not generate report PDF.');
      }

      let currentStatus: 'completed' | 'queued' | 'failed' = out.status;
      if (currentStatus === 'queued') {
        setStatus('Large report queued — waiting for PDF generation…');
        for (let i = 0; i < 45 && active && currentStatus === 'queued'; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          const list = await api<{ exports: Array<{ id: string; status: 'completed' | 'queued' | 'failed'; error?: string | null }> }>(
            '/api/reports/exports',
          );
          const match = list.exports.find((e) => e.id === out.id);
          if (match) {
            currentStatus = match.status;
            if (match.status === 'failed') {
              throw new Error(match.error ?? 'Report PDF generation failed.');
            }
          }
        }
      }

      if (!active) return;
      if (currentStatus !== 'completed') {
        throw new Error('Report PDF is still generating. Check Reports → Exports shortly.');
      }

      setStatus('Loading PDF…');
      const { blob, filename } = await fetchExportBlob(out.id);
      if (!active) return;

      const pdfBlob = new Blob([blob], { type: 'application/pdf' });
      createdUrl = URL.createObjectURL(pdfBlob);
      setFileName(filename);
      setPdfUrl(createdUrl);
      document.title = filename.replace(/\.pdf$/i, '');
    }

    generate().catch((e: unknown) => {
      if (active) setError(e instanceof Error ? e.message : 'Could not prepare report for printing.');
    });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [key, query]);

  const triggerPrint = () => {
    try {
      iframeRef.current?.contentWindow?.focus();
      iframeRef.current?.contentWindow?.print();
    } catch {
      window.print();
    }
  };

  return (
    <main style={{ display: 'flex', flexDirection: 'column', height: '100vh', margin: 0, background: '#002E31', fontFamily: 'Inter, system-ui, sans-serif' }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '10px 18px',
          background: '#002E31',
          color: '#FFFFFF',
          borderBottom: '1px solid #064B50',
          flex: 'none',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <strong style={{ fontSize: 14 }}>Adeeb Group · Report Print Preview</strong>
          <span style={{ fontSize: 12, color: '#B8D4D6' }}>{pdfUrl ? fileName : status}</span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {pdfUrl && (
            <>
              <a
                href={pdfUrl}
                download={fileName}
                style={{
                  height: 36,
                  padding: '0 14px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.28)',
                  color: '#FFFFFF',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                Download PDF
              </a>
              <button
                type="button"
                onClick={triggerPrint}
                style={{
                  height: 36,
                  padding: '0 16px',
                  borderRadius: 8,
                  border: 0,
                  background: '#006A71',
                  color: '#FFFFFF',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Print
              </button>
            </>
          )}
        </div>
      </header>

      {error ? (
        <div role="alert" style={{ margin: 24, padding: 16, borderRadius: 10, background: '#FDEEEE', color: '#A61B1B', fontSize: 14, fontWeight: 600 }}>
          {error}
        </div>
      ) : !pdfUrl ? (
        <div role="status" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#CBE3E5', fontSize: 14 }}>
          {status}
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          src={pdfUrl}
          title={fileName}
          onLoad={() => {
            if (!printedRef.current) {
              printedRef.current = true;
              window.setTimeout(triggerPrint, 350);
            }
          }}
          style={{ flex: 1, width: '100%', border: 0, background: '#FFFFFF' }}
        />
      )}
    </main>
  );
}
