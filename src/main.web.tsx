import { mountRemoteStudio } from './shell/remote-app.js';

const dispose = mountRemoteStudio('web');
if (import.meta.hot) import.meta.hot.dispose(dispose);
