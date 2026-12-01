import { useTheme } from '../theme';

/**
 * A page's h1. Classic renders exactly the old heading (same element, class and text). Observe sets it in
 * Instrument Serif (`.display-title`) with one key word in italic, e.g. "Find your next <em>opportunity</em>."
 */
export function PageTitle({ children, em, className }: { children: string; em?: string; className?: string }) {
  const theme = useTheme();
  if (theme !== 'observe') return <h1 className={className}>{children}</h1>;
  const at = em ? children.lastIndexOf(em) : -1;
  const cls = className ? `${className} display-title` : 'display-title';
  if (!em || at < 0) return <h1 className={cls}>{children}</h1>;
  return (
    <h1 className={cls}>
      {children.slice(0, at)}
      <em>{em}</em>
      {children.slice(at + em.length)}
    </h1>
  );
}
