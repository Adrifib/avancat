import { FileText, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "../../api";
import { formatShortDate } from "../../format";
import type { ReportList } from "../../types";
import { Card, Empty, ErrorState, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import "./reports.css";

const KIND = { weekly: "Setmanal", crisis: "Episodi" };

/** Informes en PDF del pacient, del més recent al més antic. */
export default function ReportsList({ version = 0 }: { version?: number }) {
  const { data, error, loading, reload } = useLoad(() => api<ReportList>("/reports"), [version]);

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
                data-testid={`report-${report.kind}-${report.period_end}`}>
                <FileText size={22} aria-hidden="true" />
                <span className="report-body">
                  <span className="report-title">
                    <span className={`report-kind report-kind-${report.kind}`}>{KIND[report.kind]}</span>
                    {formatShortDate(report.period_start)} – {formatShortDate(report.period_end)}
                  </span>
                  {report.highlight && <span className="note">{report.highlight}</span>}
                </span>
                <span className="report-open">PDF</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
