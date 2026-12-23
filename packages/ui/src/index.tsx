import {
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type PropsWithChildren,
} from 'react';

export function Page({ children }: PropsWithChildren) {
  return <main className="page">{children}</main>;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary';
}

export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={`button button--${variant} ${className}`}
    />
  );
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
}

export function Field({
  label,
  hint,
  id,
  className = '',
  ...props
}: FieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = `${inputId}-hint`;

  const describedBy = [props['aria-describedby'], hint ? hintId : undefined]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <input
        {...props}
        id={inputId}
        className={`input ${className}`}
        aria-describedby={describedBy || undefined}
      />
      {hint && (
        <small className="muted" id={hintId}>
          {hint}
        </small>
      )}
    </div>
  );
}

export function Card({ children }: PropsWithChildren) {
  return <section className="card">{children}</section>;
}

export function Notice({
  children,
  tone = 'error',
}: PropsWithChildren<{ tone?: 'error' | 'info' }>) {
  return (
    <div
      className={`notice notice--${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      {children}
    </div>
  );
}
