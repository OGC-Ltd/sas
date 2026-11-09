// Inline styles may set CSS custom properties, e.g. style={{ '--ph': color }}.
import 'react';

declare module 'react' {
  interface CSSProperties {
    [property: `--${string}`]: string | number | undefined;
  }
}
