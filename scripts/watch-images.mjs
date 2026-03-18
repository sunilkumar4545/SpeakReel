import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const publicDir = path.join(__dirname, '../public');
const outFile = path.join(__dirname, '../src/app/bg-images.ts');

function updateImagesList() {
    try {
        const files = fs.readdirSync(publicDir);
        const images = files.filter(f => f.match(/\.(jpg|jpeg|png|gif|webp|svg)$/i));
        
        const fileContent = `export const BG_IMAGES = ${JSON.stringify(images, null, 2)};\n`;
        fs.writeFileSync(outFile, fileContent, 'utf-8');
        console.log(`[Image Watcher] Updated src/app/bg-images.ts with ${images.length} images.`);
    } catch (e) {
        console.error('[Image Watcher] Error updating images list:', e);
    }
}

// Initial run
updateImagesList();

// Watch for directory changes
console.log(`[Image Watcher] Watching ${publicDir} for newly dropped images...`);
let timeout;
fs.watch(publicDir, (eventType, filename) => {
    // Debounce rapid events
    clearTimeout(timeout);
    timeout = setTimeout(() => {
        updateImagesList();
    }, 1000);
});
