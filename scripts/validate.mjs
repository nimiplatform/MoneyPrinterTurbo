import { readFileSync } from 'node:fs';
import { parseAppManifestV2 } from '@nimiplatform/app-tools/vite';

parseAppManifestV2(readFileSync(new URL('../nimi.app.yaml', import.meta.url), 'utf8'));
process.stdout.write('[nimi-app] validate local-development checks passed\n');
