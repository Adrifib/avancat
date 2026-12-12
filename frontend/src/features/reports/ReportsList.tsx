import { nativeReports, savePdf } from "./savePdf";
import { FileText, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";

import { api } from "../../api";
import { formatShortDate } from "../../format";
import type { ReportList, ReportSummary } from "../../types";
import { Card, Empty, ErrorState, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import "./reports.css";

/** «Brot» només en esclerosi múltiple: el servidor titula «Informe de brot» només en EM (docs/patologies-evidencia.md). */
const isBrot = (report: ReportSummary) => report.kind === "crisis" && /\bbrot\b/i.test(report.title);
const kindLabel = (report: ReportSummary) => (report.kind === "weekly" ? "Setmanal" : isBrot(report) ? "Brot" : "Episodi");
const fileName = (report: ReportSummary) =>
  `informe-${report.kind === "weekly" ? "setmanal" : isBrot(report) ? "brot" : "episodi"}-${report.period_end}.pdf`;
/** Fora d'EM el resum per defecte del servidor encara diu «Brot declarat». */
const highlightOf = (report: ReportSummary) =>
  report.kind === "crisis" && !isBrot(report) && report.highlight === "Brot declarat" ? "Episodi declarat" : report.highlight;

function downloadError(status: number | null) {
  if (status === 401) return "La sessió ha caducat. Torna a entrar per descarregar l’informe.";
  if (status === 403) return "No tens permís per descarregar aquest informe. Revisa el permís de dades de salut a Perfil.";
  if (status === 404) return "Aquest informe ja no existeix. Hem actualitzat la llista.";
  return "No s’ha pogut descarregar l’informe. Comprova la connexió i torna-ho a provar.";
}

/** Informes en PDF del pacient, del més recent al més antic. */
export default function ReportsList({ version = 0 }: { version?: number }) {
  const { data, error, loading, reload } = useLoad(() => api<ReportList>("/reports"), [version]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);

  /** Es baixa amb fetch per poder explicar un error (sessió, permís, informe esborrat, xarxa) en lloc
   * d'obrir una pestanya amb JSON. Un clic amb modificadors deixa fer el navegador. */
  async function download(report: ReportSummary, action: "open" | "save") {
    if (busy) return;
    setBusy(report.id);
    setFailure(null);
    let status: number | null = null;
    try {
      const response = await fetch(`/api/v1/reports/${encodeURIComponent(report.id)}/pdf`, { credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error" });
      status = response.status;
      if (!response.ok) throw new Error(String(status));
      await savePdf(await response.blob(), fileName(report), action);
    } catch (error) {
      const message = error instanceof Error && error.message === "update-required"
        ? "Actualitza l’aplicació per poder obrir i desar informes."
        : status === 200 ? "No s’ha pogut obrir o desar el PDF. Comprova el visor o tria una altra carpeta."
        : downloadError(status);
      setFailure({ id: report.id, message });
      if (status === 404) void reload();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="Informes mèdics" testId="reports">
      <p className="note" style={{ marginTop: 0 }}>
        Cada setmana tancada es genera un informe de continuïtat amb els valors dels teus símptomes, i un informe específic
        quan registres un episodi amb signes destacats. Són PDF amb format d’informe mèdic.
      </p>
      {data && (
        <p className={`reports-sharing ${data.shared_with.length ? "on" : ""}`} data-testid="reports-sharing">
          {data.shared_with.length
            ? <><ShieldCheck size={18} aria-hidden="true" />Els veu: {data.shared_with.join(", ")}.</>
            : <><ShieldAlert size={18} aria-hidden="true" />No els comparteixes amb cap professional. Ho pots activar a Perfil → Professionals associats → «Informes».</>}
        </p>
      )}
      {loading && !data && <Loading label="Carregant els informes…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.reports.length === 0 && <Empty>Encara no hi ha informes. El primer arribarà quan tanquis una setmana amb registres.</Empty>}
      {data && data.reports.length > 0 && (
        <ul className="reports">
          {data.reports.map((report) => (
            <li key={report.id}>
              <a className={`report report-${report.kind}`} href={`/api/v1/reports/${report.id}/pdf`} target="_blank" rel="noopener"
                download={fileName(report)} aria-busy={busy === report.id} onClick={(event) => {
                  if (!nativeReports() && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
                  event.preventDefault();
                  void download(report, nativeReports() ? "open" : "save");
                }}
                data-testid={`report-${report.kind}-${report.period_end}`}>
                <FileText size={22} aria-hidden="true" />
                <span className="report-body">
                  <span className="report-title">
                    <span className={`report-kind report-kind-${report.kind}`}>{kindLabel(report)}</span>
                    {formatShortDate(report.period_start)} – {formatShortDate(report.period_end)}
                  </span>
                  {highlightOf(report) && <span className="note">{highlightOf(report)}</span>}
                </span>
                <span className="report-open">{busy === report.id ? "Baixant…" : "PDF"}</span>
              </a>
              {nativeReports() && (
                <button className="btn btn-secondary" disabled={!!busy} onClick={() => void download(report, "save")}>
                  Desa el PDF
                </button>
              )}
              {failure?.id === report.id && (
                <p className="report-error" role="alert" data-testid="report-error">{failure.message}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {failure && !data?.reports.some((report) => report.id === failure.id) && (
        <p className="report-error" role="alert" data-testid="report-error">{failure.message}</p>
      )}
    </Card>
  );
}
