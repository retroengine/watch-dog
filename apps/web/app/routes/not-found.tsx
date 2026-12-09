import { data } from 'react-router';

// Framework-required export: an unknown path throws a 404 for the root error boundary to render.
export function clientLoader(): never {
  throw data(null, { status: 404 });
}

// Framework-required default export (never rendered: the loader always throws).
export default function NotFound() {
  return null;
}
