/**
 * Shared helpers for the MongoDB -> PostgreSQL migration scripts.
 * MongoDB is only ever READ by these scripts (find / countDocuments / listCollections).
 */
require('dotenv').config();
const dns = require('dns');
const fs = require('fs');
const path = require('path');
const { MongoClient, ObjectId } = require('mongodb');

// Node.js v24 on Windows breaks SRV DNS lookups against local resolvers (same fix the old db.js had)
if (process.platform === 'win32') dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);

// Mongoose collection names (lowercased, pluralised model names)
const COLLECTIONS = {
  admins: 'admins',
  propertyTypes: 'propertytypes',
  propertyConditions: 'propertyconditions',
  landmarks: 'landmarks',
  builders: 'builders',
  investors: 'investors',
  leads: 'leads',
  notifications: 'notifications',
  followUpPicks: 'followuppicks',
  jobRuns: 'jobruns',
  waTemplates: 'watemplates',
  waCampaigns: 'wacampaigns',
  waMessageLogs: 'wamessagelogs',
  waOptOuts: 'waoptouts',
};

const connectMongo = async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set (needed to read the source data)');
  const client = new MongoClient(uri, { readPreference: 'secondaryPreferred' });
  await client.connect();
  return { client, db: client.db() };
};

const isOid = (v) => v instanceof ObjectId || (v && v._bsontype === 'ObjectId');

// Any id-like value -> 24-char lowercase hex string (or null)
const hex = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (isOid(v)) return v.toHexString();
  if (typeof v === 'object' && v._id) return hex(v._id);
  return String(v).toLowerCase();
};

// BSON -> plain JSON (ObjectId -> hex string, Date -> ISO string, Decimal/Long -> number)
const toPlain = (v) => {
  if (v === null || v === undefined) return v;
  if (isOid(v)) return v.toHexString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(toPlain);
  if (typeof v === 'object') {
    if (v._bsontype === 'Decimal128' || v._bsontype === 'Long' || v._bsontype === 'Double' || v._bsontype === 'Int32') {
      return Number(v.toString());
    }
    if (v._bsontype === 'Binary') return v.toString('base64');
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = toPlain(val);
    return out;
  }
  return v;
};

const toDate = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

const writeReport = (name, data) => {
  const dir = path.join(__dirname, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
};

module.exports = { COLLECTIONS, connectMongo, isOid, hex, toPlain, toDate, writeReport, ObjectId };
