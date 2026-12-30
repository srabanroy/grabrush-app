const express = require('express');
const { router: authRoutes } = require('../authRoutes');
const { router: vendorRoutes } = require('../vendorRoutes');
const generalRoutes = require('../generalRoutes');
const { router: customerRoutes } = require('../customerRoutes');
const { router: adminRoutes } = require('../adminRoutes');
const supportRoutes = require('../supportRoutes');

function buildRouter() {
  const router = express.Router();
  // Root-level auth & general pages
  router.use('/', authRoutes);
  router.use('/', customerRoutes);
  router.use('/', supportRoutes);
  router.use('/admin', adminRoutes);
  router.use('/', generalRoutes);
  // Vendor namespace
  router.use('/vendor', vendorRoutes);
  return router;
}

module.exports = { buildRouter };