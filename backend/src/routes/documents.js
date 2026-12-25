// backend/src/routes/documents.js — files in a tenant's file: tenancy contracts, Emirates ID, passport, visa, other.
// A tenancy contract is linked to its tenancy and apartment, so it shows on the apartment page too.
const express = require('express');
const prisma = require('../db');
const { findOwned } = require('../lib/crud');
const { ah, HttpError } = require('../middleware/errorHandler');

const KINDS = ['TENANCY_CONTRACT', 'EMIRATES_ID', 'PASSPORT', 'VISA', 'OTHER'];
const TYPES = { '%PDF-': 'application/pdf', '\x89PNG': 'image/png', '\xFF\xD8\xFF': 'image/jpeg' };
const META = {
  id: true, tenantId: true, kind: true, fileName: true, mime: true, size: true, number: true, expiresAt: true, uploadedBy: true, createdAt: true,
  leaseId: true, unitId: true,
  tenant: { select: { id: true, name: true } },
  lease: { select: { id: true, startDate: true, endDate: true, rent: true, rentPeriod: true, status: true, space: { select: { code: true } }, unit: { select: { number: true } } } },
  unit: { select: { id: true, number: true } },
};

function sniff(buf) {
  const head = buf.subarray(0, 5).toString('latin1');
  for (const [magic, mime] of Object.entries(TYPES)) if (head.startsWith(magic)) return mime;
  if (buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const router = express.Router();

// ?tenantId=… for a tenant's file, ?unitId=… for everything filed against an apartment
router.get('/', ah(async (req, res) => {
  const { tenantId, unitId } = req.query;
  if (!tenantId && !unitId) throw new HttpError(422, 'tenantId or unitId is required');
  const where = { orgId: req.user.orgId };
  if (tenantId) where.tenantId = String(tenantId);
  if (unitId) where.OR = [{ unitId: String(unitId) }, { lease: { is: { unitId: String(unitId) } } }];
  res.json(await prisma.tenantDocument.findMany({ where, select: META, orderBy: [{ kind: 'asc' }, { createdAt: 'desc' }] }));
}));

router.get('/:id/file', ah(async (req, res) => {
  const d = await findOwned('tenantDocument', req.params.id, req.user.orgId);
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(d.fileName)}"`);
  res.send(Buffer.from(d.data));
}));

// body: { tenantId and/or leaseId, kind, fileName, data (base64 or data URL), number?, expiresAt? }
// With a leaseId the tenant and apartment come from that tenancy.
router.post('/', ah(async (req, res) => {
  const { kind = 'OTHER', fileName, number, expiresAt } = req.body;
  let { tenantId } = req.body;
  let leaseId = null, unitId = null;
  if (req.body.leaseId) {
    const lease = await findOwned('lease', req.body.leaseId, req.user.orgId);
    if (tenantId && tenantId !== lease.tenantId) throw new HttpError(422, 'That tenancy belongs to another tenant');
    tenantId = lease.tenantId; leaseId = lease.id; unitId = lease.unitId;
  }
  if (!tenantId) throw new HttpError(422, 'Choose the tenant or the tenancy');
  await findOwned('tenant', tenantId, req.user.orgId);
  if (!KINDS.includes(kind)) throw new HttpError(422, 'Unknown document type');
  if (kind === 'TENANCY_CONTRACT' && !leaseId) throw new HttpError(422, 'Choose the tenancy this contract is for');
  const buf = Buffer.from(String(req.body.data || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (!buf.length) throw new HttpError(422, 'Choose a file to upload');
  if (buf.length > 8 * 1024 * 1024) throw new HttpError(422, 'The file is larger than 8 MB');
  const mime = sniff(buf);
  if (!mime) throw new HttpError(422, 'Upload a photo (JPG, PNG) or a PDF');
  const exp = expiresAt ? new Date(expiresAt) : null;
  if (exp && Number.isNaN(exp.getTime())) throw new HttpError(422, 'expiresAt must be a date');
  const doc = await prisma.tenantDocument.create({
    data: {
      orgId: req.user.orgId, tenantId, kind, mime, size: buf.length, data: buf,
      fileName: String(fileName || `${kind.toLowerCase()}.${mime.split('/')[1]}`).slice(0, 200),
      number: number ? String(number).trim().slice(0, 60) : null, expiresAt: exp, uploadedBy: req.user.name, leaseId, unitId,
    },
    select: META,
  });
  // keep the tenant's ID number in step when it's blank
  if (doc.number && ['EMIRATES_ID', 'PASSPORT'].includes(kind)) {
    await prisma.tenant.updateMany({ where: { id: tenantId, orgId: req.user.orgId, OR: [{ idNumber: null }, { idNumber: '' }] }, data: { idNumber: doc.number } });
  }
  res.status(201).json(doc);
}));

router.delete('/:id', ah(async (req, res) => {
  const d = await findOwned('tenantDocument', req.params.id, req.user.orgId);
  await prisma.tenantDocument.delete({ where: { id: d.id } });
  res.status(204).end();
}));

module.exports = router;
