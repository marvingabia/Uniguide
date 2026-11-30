/**
 * Firestore Staff Account Seeder
 * Creates cashier and guidance accounts in Firestore.
 * Run: node --env-file=.env seeders/createFirestoreStaffAccounts.js
 */

import dotenv from 'dotenv';
dotenv.config();

import bcrypt from 'bcrypt';
import { db } from '../firebase-config.js';

const staffAccounts = [
  {
    firstName:  'Cashier',
    lastName:   'Officer',
    email:      'cashier@minsu.edu.ph',
    password:   'Cashier@2025',
    role:       'cashier',
  },
  {
    firstName:  'Guidance',
    lastName:   'Officer',
    email:      'guidance@minsu.edu.ph',
    password:   'Guidance@2025',
    role:       'guidance',
  }
];

const seed = async () => {
  if (!db) {
    console.error('❌ Firestore not initialized. Check firebase-key.json or .env');
    process.exit(1);
  }

  console.log('🔥 Connected to Firestore\n');

  for (const staff of staffAccounts) {
    // Check if already exists
    const snapshot = await db.collection('users')
      .where('email', '==', staff.email)
      .get();

    if (!snapshot.empty) {
      console.log(`⚠️  Account already exists: ${staff.email} (skipped)`);
      continue;
    }

    const hashed = await bcrypt.hash(staff.password, 10);
    const docRef = db.collection('users').doc();
    await docRef.set({
      firstName:  staff.firstName,
      lastName:   staff.lastName,
      email:      staff.email,
      password:   hashed,
      role:       staff.role,
      authMethod: 'local',
      isApproved: true,
      createdAt:  new Date().toISOString(),
      updatedAt:  new Date().toISOString()
    });

    console.log(`✅ Created ${staff.role} account:`);
    console.log(`   ID      : ${docRef.id}`);
    console.log(`   Email   : ${staff.email}`);
    console.log(`   Password: ${staff.password}\n`);
  }

  console.log('🎓 Done! Staff accounts are ready in Firestore.');
  process.exit(0);
};

seed().catch(err => {
  console.error('❌ Seeder error:', err.message);
  process.exit(1);
});
