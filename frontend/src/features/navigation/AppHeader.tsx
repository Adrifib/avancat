import { BookHeart, FileText, Flame, Menu, Stethoscope, UserRound, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { plural } from "../../format";
import { Button } from "../../ui";
import { useDialog } from "../../ui/useDialog";

export type MenuPage = "diari" | "informes" | "contacte" | "perfil";

const PAGES: { id: MenuPage; label: string; icon: LucideIcon; health: boolean }[] = [
  { id: "diari", label: "Diari", icon: BookHeart, health: true },
  { id: "informes", label: "Informes", icon: FileText, health: true },
  { id: "contacte", label: "Contacte professional", icon: Stethoscope, health: false },
  { id: "perfil", label: "Perfil", icon: UserRound, health: false },
];

/** Capçalera comuna: menú, logotip i ratxa de registres. */
export function TopBar({ streak, menuOpen, onMenu }: { streak: number | null; menuOpen: boolean; onMenu: () => void }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <button type="button" className="topbar-menu" data-testid="nav-menu" aria-label="Obre el menú"
          aria-haspopup="dialog" aria-expanded={menuOpen} onClick={onMenu}>
          <Menu size={26} aria-hidden="true" />
        </button>
        <span className="topbar-logo">
          <span className="brand-mark" aria-hidden="true"><img src="/logo.png" width="56" height="56" alt="" /></span>
          <span className="sr-only">Demà, millor</span>
        </span>
        {streak != null && (
          <span className="topbar-streak" data-testid="today-streak" role="img"
            aria-label={`Ratxa: ${plural(streak, "dia seguit", "dies seguits")} amb registre`}>
            <Flame size={18} aria-hidden="true" />{streak}
          </span>
        )}
      </div>
    </header>
  );
}

/** Panell lateral. Es tanca amb la creu, Escape, el botó enrere o tocant fora. */
export function SideMenu({ health, active, onSelect, onClose }: {
  health: boolean;
  active: string;
  onSelect: (page: MenuPage) => void;
  onClose: () => void;
}) {
  const dialog = useDialog<HTMLDivElement>(onClose);
  return (
    <div className="drawer-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" data-testid="side-menu" ref={dialog}>
        <div className="drawer-head">
          <h2 id="drawer-title" tabIndex={-1}>Menú</h2>
          <Button variant="ghost" className="btn-icon" onClick={onClose} aria-label="Tanca el menú"><X size={24} aria-hidden="true" /></Button>
        </div>
        <nav aria-label="Menú" className="drawer-nav">
          {PAGES.filter((page) => health || !page.health).map((page) => (
            <button key={page.id} type="button" className="drawer-item" data-testid={`nav-${page.id}`}
              aria-current={active === page.id ? "page" : undefined} onClick={() => onSelect(page.id)}>
              <page.icon size={22} aria-hidden="true" /><span>{page.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
