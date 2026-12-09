const { query } = require('../config/database');

exports.getNotifications = async (req, res) => {
  try {
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 20));
    const offset = (pageNum - 1) * limitNum;

    const validModules = new Set(['ims', 'suo_moto', 'grievance', 'platform']);
    const rawModule = String(req.query.module || '').trim().toLowerCase();
    const moduleFilter = validModules.has(rawModule) ? rawModule : null;

    const listParams = moduleFilter
      ? [req.user.id, moduleFilter, limitNum, offset]
      : [req.user.id, limitNum, offset];
    const whereClause = moduleFilter
      ? `WHERE n.user_id = $1 AND COALESCE(n.module, 'ims') = $2`
      : `WHERE n.user_id = $1`;
    const limitOffsetClause = moduleFilter ? 'LIMIT $3 OFFSET $4' : 'LIMIT $2 OFFSET $3';

    const countParams = moduleFilter ? [req.user.id, moduleFilter] : [req.user.id];

    const [notifications, unreadCount, totalCountRes, unreadByModRes] = await Promise.all([
      query(
        `SELECT n.*, i.reference_id FROM notifications n
         LEFT JOIN incidents i ON i.id = n.incident_id
         ${whereClause}
         ORDER BY n.created_at DESC
         ${limitOffsetClause}`,
        listParams
      ),
      query(
        'SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = FALSE',
        [req.user.id]
      ),
      query(
        `SELECT COUNT(*) FROM notifications n ${whereClause}`,
        countParams
      ),
      query(
        `SELECT COALESCE(module, 'ims') AS module, COUNT(*)::int AS cnt
         FROM notifications
         WHERE user_id = $1 AND is_read = FALSE
         GROUP BY COALESCE(module, 'ims')`,
        [req.user.id]
      )
    ]);

    const unreadByModule = { ims: 0, suo_moto: 0, grievance: 0, platform: 0 };
    for (const r of unreadByModRes.rows) {
      if (Object.prototype.hasOwnProperty.call(unreadByModule, r.module)) {
        unreadByModule[r.module] = r.cnt;
      }
    }

    const total = parseInt(totalCountRes.rows[0]?.count || '0', 10);
    const totalPages = Math.max(1, Math.ceil(total / limitNum));

    res.json({
      notifications: notifications.rows,
      unreadCount: parseInt(unreadCount.rows[0]?.count || '0', 10),
      unreadByModule,
      total,
      page: pageNum,
      totalPages
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
};

exports.markAsRead = async (req, res) => {
  try {
    const { id } = req.params;
    if (id === 'all') {
      await query(
        'UPDATE notifications SET is_read = TRUE WHERE user_id = $1',
        [req.user.id]
      );
    } else {
      await query(
        'UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2',
        [id, req.user.id]
      );
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to mark notification' });
  }
};
