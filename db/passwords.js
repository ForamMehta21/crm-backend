// Replaces the Admin model's pre('save') hook and matchPassword() method.
const bcrypt = require('bcryptjs');

const hashPassword = async (plain) => bcrypt.hash(plain, await bcrypt.genSalt(10));
const matchPassword = (plain, hash) => bcrypt.compare(plain || '', hash || '');

module.exports = { hashPassword, matchPassword };
