'use strict';

// Copies students.passcode into studentSecrets/{studentId} and strips the field from students.
// Existing secrets are never overwritten (a teacher may already have reset the passcode).
async function migratePasscodes(db, FieldValue, { dryRun = false } = {}) {
  const snap = await db.collection('students').get();
  const summary = { scanned: snap.size, copied: 0, alreadyHadSecret: 0, stripped: 0, skippedNoPasscode: 0, dryRun };
  const pending = [];

  for (const doc of snap.docs) {
    const data = doc.data();
    const hasLegacy = Object.prototype.hasOwnProperty.call(data, 'passcode');
    if (!hasLegacy) { summary.skippedNoPasscode++; continue; }
    const secretRef = db.collection('studentSecrets').doc(doc.id);
    const secret = await secretRef.get();
    const passcode = String(data.passcode == null ? '' : data.passcode).trim();
    pending.push({ doc, secretRef, needsCopy: !secret.exists && !!passcode });
    if (secret.exists) summary.alreadyHadSecret++;
  }

  if (!dryRun) {
    for (let i = 0; i < pending.length; i += 200) {
      const batch = db.batch();
      pending.slice(i, i + 200).forEach(({ doc, secretRef, needsCopy }) => {
        if (needsCopy) {
          batch.set(secretRef, {
            passcode: String(doc.data().passcode).trim(),
            studentEmail: String(doc.data().email || '').toLowerCase(),
            updatedAt: FieldValue.serverTimestamp(),
            migrated: true
          });
        }
        batch.update(doc.ref, { passcode: FieldValue.delete() });
      });
      await batch.commit();
    }
  }
  pending.forEach(p => { if (p.needsCopy) summary.copied++; summary.stripped++; });
  return summary;
}

module.exports = { migratePasscodes };
