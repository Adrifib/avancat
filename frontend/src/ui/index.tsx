import { useEffect, useRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger" };

export function Button({ variant = "primary", className = "", type = "button", ...props }: ButtonProps) {
  return <button type={type} className={`btn btn-${variant} ${className}`} {...props} />;
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className="field-hint" id={htmlFor ? `${htmlFor}-hint` : undefined}>{hint}</p>}
    </div>
  );
}

export function Dialog({ labelledBy, onClose, children }: { labelledBy: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => { dialog.close(); };
  }, []);

  return (
    <dialog ref={ref} className="sheet" aria-labelledby={labelledBy} onCancel={event => {
      event.preventDefault();
      onClose();
    }}>
      {children}
    </dialog>
  );
}

export function Loading({ label = "Carregant…" }: { label?: string }) {
  return <p className="state state-loading" role="status" aria-live="polite">{label}</p>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state state-error" role="alert" data-testid="app-error">
      <p>{message}</p>
      {onRetry && <Button variant="secondary" onClick={onRetry} data-testid="retry">Torna-ho a provar</Button>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="state state-empty">{children}</p>;
}

export function Card({ title, children, className = "", testId }: { title?: string; children: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={`card ${className}`} data-testid={testId}>
      {title && <h2 className="card-title">{title}</h2>}
      {children}
    </section>
  );
}
