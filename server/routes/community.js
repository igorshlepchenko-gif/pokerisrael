const express = require('express');
const rateLimit = require('express-rate-limit');
const ctrl = require('../controllers/communityController');
const { authenticate } = require('../middleware/auth');
const { hasCommunityAccess, isCommunityPublic } = require('../services/community');

const router = express.Router();

// Reading is open to guests: identify the user if the token is good, never refuse.
// Reuses authenticate() so token revocation and disabled users apply here too.
const optionalAuth = (req, res, next) => {
  if (!req.cookies?.pli_token && !req.headers.authorization) return next();
  // A failed check calls res.status().json(): swallow that and carry on as a guest
  const quiet = {
    status: () => ({ json: () => next() }),
    set: (...a) => res.set(...a),
    cookie: (...a) => res.cookie(...a),
  };
  return authenticate(req, quiet, next);
};

const gate = (req, res, next) => (hasCommunityAccess(req.user) ? next() : res.status(404).json({ message: 'לא נמצא' }));
const read = [optionalAuth, gate];
const write = [authenticate, gate];

const perUser = (max, minutes, message) => rateLimit({
  windowMs: minutes * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `u${req.user.id}`,
  message: { message },
});
// Each of these costs a moderation call
const postLimit = perUser(10, 60, 'פרסמת הרבה פוסטים, נסה שוב מאוחר יותר');
const commentLimit = perUser(30, 10, 'יותר מדי תגובות, נסה שוב בעוד כמה דקות');
const profileLimit = perUser(20, 60, 'יותר מדי שינויים, נסה שוב מאוחר יותר');
const reportLimit = perUser(20, 60, 'יותר מדי דיווחים, נסה שוב מאוחר יותר');

router.get('/access', optionalAuth, (req, res) =>
  res.json({ enabled: hasCommunityAccess(req.user), public: isCommunityPublic() }));

router.get('/me', write, ctrl.getMe);
router.put('/me', write, profileLimit, ctrl.updateMe);
router.get('/share-options/:handId', write, ctrl.shareOptions);

router.get('/spotlight', read, ctrl.spotlight);
router.get('/posts', read, ctrl.listPosts);
router.get('/posts/:id', read, ctrl.getPost);
router.post('/posts', write, postLimit, ctrl.createPost);
router.patch('/posts/:id/identity', write, ctrl.postOwner.setIdentity);
router.delete('/posts/:id', write, ctrl.postOwner.remove);
router.post('/posts/:id/vote', write, ctrl.vote);
router.post('/posts/:id/comments', write, commentLimit, ctrl.createComment);

router.patch('/comments/:id/identity', write, ctrl.commentOwner.setIdentity);
router.delete('/comments/:id', write, ctrl.commentOwner.remove);
router.post('/comments/:id/like', write, ctrl.toggleLike);
router.post('/reports', write, reportLimit, ctrl.report);

module.exports = router;
