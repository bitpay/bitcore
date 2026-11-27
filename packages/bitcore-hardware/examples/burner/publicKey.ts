import 'source-map-support/register.js';
import { HwProxy } from '../../src/index.js';

await HwProxy.connect('burner', 'nfc');
console.log('Tap an NFC reader with a burner device...');
console.log(await HwProxy.getPublicKey({ vendor: 'burner' }));
await HwProxy.disconnect();
