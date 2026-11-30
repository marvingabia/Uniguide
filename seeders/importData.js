/**
 * IMPORT ALL DATA TO NEW FIREBASE PROJECT
 * Run after updating .env with new Firebase credentials:
 * node --env-file=.env seeders/importData.js backup-YYYY-MM-DD.json
 */

import dotenv from 'dotenv';
dotenv.config();
import { db } from '../firebase-config.js';
import fs from 'fs';

const importData = async () => {
  const filename = process.argv[2];
  
  if (!filename) {
    console.error('❌ Usage: node seeders/importData.js backup-YYYY-MM-DD.json');
    process.exit(1);
  }

  if (!fs.existsSync(filename)) {
    console.error(`❌ File not found: ${filename}`);
    process.exit(1);
  }

  console.log(`📦 Importing data from ${filename}...\n`);
  
  const data = JSON.parse(fs.readFileSync(filename, 'utf8'));
  let totalImported = 0;

  for (const [collection, documents] of Object.entries(data)) {
    if (!documents || documents.length === 0) {
      console.log(`⏭️  ${collection}: empty, skipping`);
      continue;
    }

    console.log(`📥 Importing ${collection} (${documents.length} docs)...`);
    
    // Import in batches of 500
    const batchSize = 500;
    for (let i = 0; i < documents.length; i += batchSize) {
      const batch = db.batch();
      const chunk = documents.slice(i, i + batchSize);
      
      chunk.forEach(doc => {
        const { id, ...data } = doc;
        const ref = db.collection(collection).doc(id);
        batch.set(ref, data);
      });
      
      await batch.commit();
    }
    
    totalImported += documents.length;
    console.log(`✅ ${collection}: ${documents.length} imported`);
  }

  console.log(`\n✅ IMPORT COMPLETE!`);
  console.log(`📊 Total imported: ${totalImported} documents`);
  process.exit(0);
};

importData().catch(err => {
  console.error('❌ Import failed:', err.message);
  process.exit(1);
});
