import type {
  NimiModelPillIntrinsicProps,
  NimiShellBootstrap,
  NimiShellIntrinsicProps,
  NimiStatusPillIntrinsicProps,
} from '@nimiplatform/app-shell';
import type { Ref } from 'react';

declare global {
  const __MPT_DESKTOP_BOOTSTRAP__: NimiShellBootstrap;
  const __MPT_MOBILE_BOOTSTRAP__: NimiShellBootstrap;
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps & { ref?: Ref<HTMLElement> };
      'nimi-status-pill': NimiStatusPillIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}
