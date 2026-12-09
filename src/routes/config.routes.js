const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/role.middleware');
const env = require('../config/env');
const { SystemSetting } = require('../models');

// GET /api/v1/config/maps-key — expose Google Maps API key to authenticated users
router.get('/maps-key', authenticate, (req, res) => {
  // Prevent browser caching so the key is always fresh
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.set('Surrogate-Control', 'no-store');
  res.json({
    success: true,
    data: {
      googleMapsApiKey: env.GOOGLE_MAPS_API_KEY || null,
    },
  });
});

// ── Weekend Policy ──────────────────────────────────────────────
// Values: 'sunday_only' | 'saturday_sunday'
// Default: 'sunday_only'

// GET /api/v1/config/weekend-policy — read weekend policy (any authenticated user)
router.get('/weekend-policy', authenticate, async (req, res) => {
  try {
    const setting = await SystemSetting.findByPk('weekend_policy');
    res.json({
      success: true,
      data: { weekendPolicy: setting ? setting.value : 'sunday_only' },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/v1/config/weekend-policy — update weekend policy (admin only)
router.put('/weekend-policy', authenticate, requirePermission('settings:update'), async (req, res) => {
  try {
    const { weekendPolicy } = req.body;
    if (!['sunday_only', 'saturday_sunday'].includes(weekendPolicy)) {
      return res.status(400).json({
        success: false,
        message: 'weekendPolicy must be "sunday_only" or "saturday_sunday"',
      });
    }

    await SystemSetting.upsert({ key: 'weekend_policy', value: weekendPolicy });

    res.json({
      success: true,
      data: { weekendPolicy },
      message: 'Weekend policy updated successfully.',
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/v1/config/pt-slabs — read PT slabs (any authenticated user)
router.get('/pt-slabs', authenticate, async (req, res) => {
  try {
    const setting = await SystemSetting.findByPk('pt_slabs');
    let slabs;
    if (setting) {
      slabs = JSON.parse(setting.value);
    } else {
      slabs = [
        { from: 0, to: 18750, amount: 0 },
        { from: 18751, to: 25000, amount: 125 },
        { from: 25001, to: 33333, amount: 167 },
        { from: 33334, to: null, amount: 208 },
      ];
    }
    res.json({
      success: true,
      data: slabs,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/v1/config/pt-slabs — update PT slabs (admin only)
router.put('/pt-slabs', authenticate, requirePermission('settings:update'), async (req, res) => {
  try {
    const { slabs } = req.body;
    if (!Array.isArray(slabs)) {
      return res.status(400).json({
        success: false,
        message: 'slabs must be an array',
      });
    }

    for (const slab of slabs) {
      if (typeof slab.from !== 'number' || slab.amount === undefined || typeof slab.amount !== 'number') {
        return res.status(400).json({
          success: false,
          message: 'Each slab must have numeric "from" and "amount" fields',
        });
      }
    }

    await SystemSetting.upsert({ key: 'pt_slabs', value: JSON.stringify(slabs) });

    res.json({
      success: true,
      data: slabs,
      message: 'PT slabs updated successfully.',
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


// ── Late Attendance Threshold (Req 5.3) ──────────────────────────
// Values: integer minutes (default 60 = 1 hour)
router.get('/late-threshold', authenticate, async (req, res) => {
  try {
    const setting = await SystemSetting.findByPk('late_threshold_minutes');
    const minutes = setting ? parseInt(setting.value, 10) : 60;
    res.json({
      success: true,
      data: {
        lateThresholdMinutes: isNaN(minutes) ? 60 : minutes,
        description: 'Grace period threshold before marking arrival as late (default: 60 minutes / 1 hour)',
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/late-threshold', authenticate, requirePermission('settings:update'), async (req, res) => {
  try {
    const { lateThresholdMinutes } = req.body;
    const minutes = parseInt(lateThresholdMinutes, 10);
    if (isNaN(minutes) || minutes < 0 || minutes > 360) {
      return res.status(400).json({
        success: false,
        message: 'lateThresholdMinutes must be an integer between 0 and 360 minutes',
      });
    }

    await SystemSetting.upsert({ key: 'late_threshold_minutes', value: String(minutes) });

    res.json({
      success: true,
      data: { lateThresholdMinutes: minutes },
      message: `Late threshold updated successfully to ${minutes} minutes.`,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── Approval Matrix Rules (Leaves & Expenses) ──────────────────
router.get('/approval-matrix', authenticate, async (req, res) => {
  try {
    const approvalMatrixService = require('../services/approval_matrix.service');
    const rules = await approvalMatrixService.getConfigs(req.query.module || null);
    res.json({ success: true, data: rules });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/approval-matrix', authenticate, requirePermission('settings:update'), async (req, res, next) => {
  try {
    const approvalMatrixService = require('../services/approval_matrix.service');
    const saved = await approvalMatrixService.upsertConfig(req.body);
    res.json({ success: true, data: saved, message: 'Approval matrix rule saved successfully.' });
  } catch (err) {
    next(err);
  }
});

router.delete('/approval-matrix/:id', authenticate, requirePermission('settings:update'), async (req, res, next) => {
  try {
    const approvalMatrixService = require('../services/approval_matrix.service');
    await approvalMatrixService.deleteConfig(req.params.id);
    res.json({ success: true, message: 'Approval matrix rule deleted.' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;