import ReportsList from "../features/reports/ReportsList";

export default function Reports({ version }: { version: number }) {
  return (
    <div className="screen">
      <header className="screen-head"><h1>Informes</h1></header>
      <ReportsList version={version} />
    </div>
  );
}
