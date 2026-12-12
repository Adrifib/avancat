// Guia dels tràmits i seguiment per fases de cada ajuda (discapacitat i dependència a Catalunya).
// Fonts (desembre 2026): Decret llei 7/2026 (DOGC 2/12/2026), Llei 4/2026 i RDL 36/2026 de dependència,
// manual de sol·licitud del grau de discapacitat de la Generalitat i dades d'espera publicades.
import { formatDate, formatDays } from "./money";
import { AID_STATUS_LABELS, AID_TYPE_LABELS } from "./types";
import type { Aid, AidSummary } from "./types";

type Step = { key: string; label: string; date: string | null; hint: string };

export function aidSteps(aid: Aid, row: AidSummary | undefined): Step[] {
  const closed = aid.status === "denied" || aid.status === "withdrawn";
  const steps: Step[] = [
    { key: "applied", label: "Sol·licitud", date: aid.applied_on, hint: "Amb informes mèdics recents" },
  ];
  if (aid.type === "disability" || aid.type === "dependence") {
    steps.push({
      key: "assessed", label: aid.type === "dependence" ? "Visita de valoració" : "Valoració al CAD", date: aid.assessed_on,
      hint: aid.type === "dependence" ? "Visita a casa per aplicar el barem" : "Equip mèdic, psicològic i social",
    });
  }
  steps.push({
    key: "resolved", label: closed ? AID_STATUS_LABELS[aid.status] : "Resolució", date: aid.resolved_on,
    hint: aid.type === "disability" ? "Grau en %; el 33 % obre drets" : aid.type === "dependence" ? "Grau I, II o III" : "Concessió o denegació",
  });
  if (aid.type === "dependence" && !closed) {
    steps.push({ key: "pia", label: "PIA", date: aid.pia_on, hint: "Serveis socials tria el servei o la prestació" });
  }
  if (!closed) {
    steps.push({ key: "paid", label: "Primer cobrament", date: row?.first_payment_on ?? null, hint: "Aquí acaba l’espera econòmica" });
  }
  return steps;
}

/** Què pot fer la persona ara mateix segons la fase del tràmit. */
export function nextAction(aid: Aid, row: AidSummary | undefined): string {
  if (aid.status === "denied") {
    return "Si no hi estàs d’acord, presenta una reclamació dins del termini que indica la resolució. Demana ajuda a la treballadora social o a una associació.";
  }
  if (aid.status === "withdrawn") return "Tràmit desistit. Pots tornar-lo a sol·licitar quan vulguis.";
  if (row?.overdue_days && row.overdue_days > 0 && aid.status === "pending") {
    return "Ja supera el termini de referència. Pots reclamar per escrit a l’administració i presentar una queixa gratuïta al Síndic de Greuges. Adjunta aquest resum de costos.";
  }
  if (aid.status === "pending" && (aid.type === "disability" || aid.type === "dependence") && !aid.assessed_on) {
    return "Esperant la cita de valoració. Mantén al dia els informes mèdics i anota quan et citin.";
  }
  if (aid.status === "pending") return "Valoració feta: falta la resolució. Continua guardant els tiquets de les despeses.";
  if (aid.type === "dependence" && !aid.pia_on) {
    return "Grau reconegut. Ara serveis socials ha de fer el PIA: demana cita i pregunta per la prestació o el servei que et convé.";
  }
  if (!row?.first_payment_on) return "Aprovada però encara sense cobrar. Registra el primer cobrament quan arribi.";
  return "Tràmit completat. Revisa si cal demanar una revisió del grau si la malaltia avança.";
}

export function WaitStatus({ row }: { row: AidSummary }) {
  if (row.legal_days == null) return null;
  const waited = row.days_to_resolution ?? row.elapsed_days;
  const ratio = Math.min(1, waited / Math.max(row.legal_days, waited, 1));
  const legalAt = Math.min(1, row.legal_days / Math.max(row.legal_days, waited, 1));
  const overdue = (row.overdue_days ?? 0) > 0;
  return (
    <div className="costs-wait" data-testid="costs-wait-status">
      <div className="costs-wait-track" aria-hidden="true">
        <span className={overdue ? "costs-wait-fill costs-wait-over" : "costs-wait-fill"} style={{ width: `${Math.round(ratio * 100)}%` }} />
        <span className="costs-wait-mark" style={{ left: `${Math.round(legalAt * 100)}%` }} />
      </div>
      <p className={overdue ? "costs-wait-text costs-wait-text-over" : "costs-wait-text"}>
        {row.days_to_resolution == null ? `Porta ${formatDays(waited)}` : `Resolta en ${formatDays(waited)}`}
        {" · termini de referència "}{formatDays(row.legal_days)}
        {overdue ? ` · ${formatDays(row.overdue_days)} fora de termini` : ""}
      </p>
    </div>
  );
}

export function AidTimeline({ aid, row }: { aid: Aid; row: AidSummary | undefined }) {
  const steps = aidSteps(aid, row);
  const current = steps.findIndex((step) => !step.date);
  return (
    <ol className="costs-steps" aria-label={`Fases de ${AID_TYPE_LABELS[aid.type].toLowerCase()}`}>
      {steps.map((step, index) => {
        const state = step.date ? "done" : index === current ? "current" : "todo";
        return (
          <li key={step.key} className={`costs-step costs-step-${state}`}>
            <span className="costs-step-dot" aria-hidden="true" />
            <span className="costs-step-label">{step.label}</span>
            <span className="costs-step-date">{step.date ? formatDate(step.date) : state === "current" ? "Ara" : "Pendent"}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function ProcedureGuide() {
  return (
    <details className="costs-guide" data-testid="costs-guide">
      <summary>Com funcionen els ajuts? Guia ràpida a Catalunya</summary>
      <div className="costs-guide-body">
        <p className="costs-note">
          Pots demanar el grau de discapacitat i la dependència alhora amb un únic formulari, en línia (amb idCAT Mòbil) o
          presencialment. Els informes mèdics han de ser dels darrers dos anys.
        </p>
        <h3>Grau de discapacitat</h3>
        <ol>
          <li><strong>Sol·licitud</strong> amb l’informe mèdic de neurologia (és obligatori; se n’hi poden adjuntar fins a 4).</li>
          <li><strong>Valoració</strong> al Centre d’Atenció a la Discapacitat (CAD): metge, psicòleg i treballador social. Si els informes són suficients, es pot fer a distància.</li>
          <li><strong>Resolució</strong> amb un percentatge. Amb un 33 % o més: reducció a l’IRPF, reserva de places a l’ocupació pública, descomptes al transport i, si hi ha mobilitat reduïda, targeta d’aparcament.</li>
          <li><strong>Revisió</strong>: la pots demanar quan la malaltia avança.</li>
        </ol>
        <p className="costs-note">Temps real a Catalunya: 495 dies de mitjana i més de 170.000 persones esperant (desembre de 2026). No hi ha un termini legal fix; a partir de 6 mesos la Generalitat pot reforçar l’expedient.</p>
        <h3>Dependència</h3>
        <ol>
          <li><strong>Sol·licitud</strong> amb l’informe de salut del CAP o de l’especialista.</li>
          <li><strong>Visita de valoració</strong> a casa per aplicar el barem (BVD).</li>
          <li><strong>Resolució del grau</strong>: I (moderada), II (severa) o III (gran dependència).</li>
          <li><strong>PIA</strong>: la treballadora social de serveis socials acorda el servei o la prestació (ajuda a domicili, centre de dia, prestació per a la persona cuidadora, assistent personal…).</li>
          <li><strong>Primer cobrament o inici del servei</strong>: fins aquí, tot ho paga la família.</li>
        </ol>
        <p className="costs-note">El termini legal ara és de 3 mesos (Llei 4/2026). La realitat: unes 82.000 persones esperant a Catalunya i uns 270 dies fins a la prestació.</p>
        <h3>Si l’espera s’allarga</h3>
        <ul>
          <li>Reclama per escrit a l’administració i demana en quin punt és l’expedient.</li>
          <li>Presenta una queixa al <strong>Síndic de Greuges</strong> de Catalunya: és gratuïta.</li>
          <li>Porta aquest resum de costos a la treballadora social o a l’associació d’esclerosi múltiple: és la prova del que esteu assumint.</li>
        </ul>
        <p className="costs-note">Informació orientativa, no és assessorament legal. Fonts: Decret llei 7/2026, Llei 4/2026 i Generalitat de Catalunya.</p>
      </div>
    </details>
  );
}

