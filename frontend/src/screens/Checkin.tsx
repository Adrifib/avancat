import { X } from "lucide-react";
import { formatDate } from "../format";
import type { CatalogItem, Daily, Session } from "../types";
import { Button } from "../ui";
import { useDialog } from "../ui/useDialog";
import CheckinForm from "./CheckinForm";

/** Edit sheet for a day's log (opened from Diari). */
export default function Checkin({ session, catalog, date, existing, onSaved, onClose }: {
  session: Session;
  catalog: CatalogItem[];
  date: string;
  existing: Daily | null;
  onSaved: (entry: Daily) => void;
  onClose: () => void;
}) {
  const dialog = useDialog<HTMLDivElement>(onClose);
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="checkin-title" ref={dialog}>
      <div className="sheet-body stack">
        <header className="sheet-head">
          <h2 id="checkin-title" tabIndex={-1}>Registre del {formatDate(date)}</h2>
          <Button variant="ghost" className="btn-icon" onClick={onClose} aria-label="Tanca"><X size={22} aria-hidden="true" /></Button>
        </header>
        <CheckinForm session={session} catalog={catalog} date={date} existing={existing} onSaved={onSaved} submitLabel="Desa el registre" textAssistant={false} />
      </div>
    </div>
  );
}
