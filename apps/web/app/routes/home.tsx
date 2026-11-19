import type { Route } from './+types/home';
import { Welcome } from '../welcome/welcome';

export function meta(): Route.MetaDescriptors {
  return [{ title: 'Watchdog' }, { name: 'description', content: 'Website and API monitoring.' }];
}

// Framework-required default export.
export default function Home() {
  return <Welcome />;
}
