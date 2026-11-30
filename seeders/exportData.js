/**
 * EXPORT ALL DATA FROM OLD FIREBASE PROJECT
 * Run bukas 8AM after quota reset:
 * node --env-file=.env seeders/exportData.js
 */

import dotenv from 'dotenv';
dotenv.config();
import { db } from '../firebase-config.js';
import fs from 'fs';

const COLLECTIONS = [
  'users',
  'applications', 
  'appointmentRequests',
  'notifications',
  'announcements',
  'timeSlots',
  'counselingSessions',
  'studentProfiles'
];

const exportData = async () => {
  console.log('📦 Exporting all data from Firebase...\n');
  
  const exportedData = {};
  let totalDocs = 0;

  for (const collection of COLLECTIONS) {
    try {
      const snapshot = await db.collection(collection).get();
      exportedData[collection] = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      totalDocs += snapshot.docs.length;
      console.log(`✅ ${collection}: ${snapshot.docs.length} documents`);
    } catch (err) {
      console.error(`❌ ${collection}: ${err.message}`);
      exportedData[collection] = [];
    }
  }

  // Save to file
  const filename = `backup-${new Date().toISOString().split('T')[0]}.json`;
  fs.writeFileSync(filename, JSON.stringify(exportedData, null, 2));
  
  console.log(`\n✅ EXPORT COMPLETE!`);
  console.log(`📁 Saved to: ${filename}`);
  console.log(`📊 Total documents: ${totalDocs}`);
  process.exit(0);
};

exportData().catch(err => {
  console.error('❌ Export failed:', err.message);
  process.exit(1);
});
