import { Sprint } from '../pages/Sprint.tsx';
import { mount } from './mount.tsx';
import { registerServiceWorker } from '../sprint/sw-register.ts';

mount(<Sprint />);
registerServiceWorker();
