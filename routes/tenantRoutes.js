const express = require('express');
const router = express.Router();
const {
  getTenants,
  getTenant,
  createTenant,
  updateTenant,
  createTenantAdmin,
} = require('../controllers/tenantController');
const { protect, superAdminOnly } = require('../middleware/auth');

router.route('/')
  .get(protect, superAdminOnly, getTenants)
  .post(protect, superAdminOnly, createTenant);

router.route('/:id')
  .get(protect, superAdminOnly, getTenant)
  .put(protect, superAdminOnly, updateTenant);

router.post('/:id/admins', protect, superAdminOnly, createTenantAdmin);

module.exports = router;
