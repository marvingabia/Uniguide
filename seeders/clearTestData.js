/**
 * Clear Test Data Script
 * Deletes all test data from Firestore but KEEPS staff accounts (cashier, guidance)
 * 
 * Run: node --env-file=.env seeders/clearTestData.js
 */

import dotenv from 'dotenv';
dotenv.config();

import { db } from '../firebase-config.js';

// Collections to fully clear
const COLLECTIONS_TO_CLEAR = [
  'applications',
  'appointmentRequests',
  'appointments',
  'notifications',
  'announcements',
  'timeSlots',
  'counselingSessions',
  'studentProfiles',
];

// Staff emails to KEEP
const KEEP_EMAILS = [
  'cashier@minsu.edu.ph',
  'guidance@minsu.edu.ph'
];

const deleteCollection = async (collectionName) => {
  const snapshot = await db.collection(collectionName).get();
  if (snapshot.empty) {
    console.log(`  ⏭️  ${collectionName}: empty, skipping`);
    return 0;
  }

  const batch = db.batch();
  let count = 0;
  snapshot.docs.forEach(doc => {
    batch.delete(doc.ref);
    count++;
  });
  await batch.commit();
  return count;
};

const clearTestData = async () => {
  if (!db) {
    console.error('❌ Firestore not initialized. Check .env / firebase-key.json');
    process.exit(1);
  }

  console.log('');
  console.log('========================================');
  console.log('🧹 CLEARING TEST DATA FROM FIRESTORE');
  console.log('========================================');
  console.log('⚠️  Staff accounts will be KEPT');
  console.log('⚠️  All other data will be DELETED');
  console.log('');

  // 1. Clear all non-user collections
  for (const col of COLLECTIONS_TO_CLEAR) {
    try {
      const count = await deleteCollection(col);
      if (count > 0) console.log(`  ✅ ${col}: deleted ${count} documents`);
      else console.log(`  ⏭️  ${col}: empty`);
    } catch (err) {
      console.error(`  ❌ ${col}: ${err.message}`);
    }
  }

  // 2. Delete STUDENT users only (keep cashier + guidance)
  console.log('');
  console.log('  Processing users collection...');
  try {
    const snapshot = await db.collection('users').get();
    const toDelete = [];
    const toKeep = [];

    snapshot.docs.forEach(doc => {
      const data = doc.data();
      if (KEEP_EMAILS.includes(data.email)) {
        toKeep.push(data.email);
      } else {
        toDelete.push(doc.ref);
      }
    });

    if (toDelete.length > 0) {
      const batch = db.batch();
      toDelete.forEach(ref => batch.delete(ref));
      await batch.commit();
      console.log(`  ✅ users: deleted ${toDelete.length} test users`);
    } else {
      console.log(`  ⏭️  users: no test users to delete`);
    }

    console.log(`  ✅ Kept staff accounts: ${toKeep.join(', ')}`);
  } catch (err) {
    console.error(`  ❌ users: ${err.message}`);
  }

  console.log('');
  console.log('========================================');
  console.log('✅ DONE — System is clean and ready!');
  console.log('');
  console.log('Staff accounts still active:');
  KEEP_EMAILS.forEach(e => console.log(`  • ${e}`));
  console.log('========================================');
  process.exit(0);
};

clearTestData().catch(err => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
