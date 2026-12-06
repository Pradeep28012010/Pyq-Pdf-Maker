const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');
const fs = require('fs');

const app = express();

app.use(cors());
app.use(express.json());

const MARKS_BASE = 'https://production.getmarks.app';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function getClient(token) {
  return axios.create({
    baseURL: MARKS_BASE,
    headers: {
      'User-Agent': USER_AGENT,
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    },
    timeout: 15000
  });
}

// In-memory cache for questions
const questionCache = new Map();

// Map of human readable slugs / names to official MARKS MongoDB ObjectIDs
const EXAM_ID_MAP = {
  'jee-main': '615f0e999476412f48314daf',
  'jee-advanced': '616059150283de43c87e3e21',
  'neet': '6160594a0283de43c87e3e22',
  'bitsat': '61a8a124e8ce0dc8a5c62d2c',
  'wbjee': '61961adca5a5260118868013',
  'mht-cet': '61c05599e8ce0dc8a5c62d32',
  'kcet': '62962075e7f8e9ac4daeafda',
  'nta-abhyas': '616059af0283de43c87e3e23',
  'nda': '61961abda5a5260118868012',
  'cbse-12': '6943ebc753e4e1880190efca'
};

function resolveExamId(id) {
  if (!id) return '615f0e999476412f48314daf';
  return EXAM_ID_MAP[id.toLowerCase()] || id;
}

// Load demo data safely
let demoData = null;
try {
  demoData = require('./demo_data.json');
} catch (e) {
  try {
    demoData = require('../demo_data.json');
  } catch (err) {
    console.warn('Could not load demo_data.json:', err.message);
  }
}

// Create express router
const router = express.Router();

router.get('/health', (req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

// Verify user token and get profile
router.post('/verify-token', async (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ success: false, error: 'Token is required' });

  try {
    const client = getClient(token);
    const response = await client.get('/api/v4/user/me');
    const userData = response.data?.data?.user;

    return res.json({
      success: true,
      user: {
        id: userData?._id,
        name: userData?.name || 'Marks Student',
        email: userData?.email || '',
        phone: userData?.phone || '',
        isPremium: Boolean(userData?.isPremium || userData?.isSubscribed),
        premiumModules: userData?.premiumModules || [],
        targetYear: userData?.targetYear?.title || '',
        examCategory: userData?.examCategory || 'JEE',
        avatar: userData?.avatar || ''
      }
    });
  } catch (err) {
    console.error('Token verification error:', err.response?.data || err.message);
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }
});

// Get Exams list
router.get('/exams', async (req, res) => {
  const exams = [
    { id: '615f0e999476412f48314daf', slug: 'jee-main', title: 'JEE Main', category: 'Engineering' },
    { id: '616059150283de43c87e3e21', slug: 'jee-advanced', title: 'JEE Advanced', category: 'Engineering' },
    { id: '6160594a0283de43c87e3e22', slug: 'neet', title: 'NEET', category: 'Medical' },
    { id: '61a8a124e8ce0dc8a5c62d2c', slug: 'bitsat', title: 'BITSAT', category: 'Engineering' },
    { id: '61961adca5a5260118868013', slug: 'wbjee', title: 'WBJEE', category: 'Engineering' },
    { id: '61c05599e8ce0dc8a5c62d32', slug: 'mht-cet', title: 'MHT CET', category: 'Engineering' },
    { id: '6943ebc753e4e1880190efca', slug: 'cbse-12', title: 'CBSE Class 12', category: 'Boards' }
  ];

  return res.json({ success: true, exams });
});

// Get subjects for an exam
router.get('/exam/:examId/subjects', async (req, res) => {
  const rawExamId = req.params.examId;
  const examId = resolveExamId(rawExamId);
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ success: false, error: 'Token required' });

  const client = getClient(token);
  console.log(`Fetching subjects for examId: ${examId}`);

  try {
    const response = await client.get(`/api/v4/cpyqb/exam/${examId}?platform=web`);
    const examData = response.data?.data;
    const rawSubjects = examData?.subjects || [];
    
    console.log(`Successfully fetched ${rawSubjects.length} subjects for ${examData?.title || examId}`);

    const subjects = rawSubjects.map(s => ({
      id: s.id || s._id,
      title: s.title || s.name,
      icon: s.icon,
      totalQuestions: s.totalQuestions || 0,
      chaptersCount: s.chaptersCount || 0
    }));

    return res.json({
      success: true,
      examTitle: examData?.title || rawExamId,
      examId,
      subjects
    });
  } catch (err) {
    console.error(`Failed to fetch subjects for ${examId}:`, err.response?.data || err.message);
    return res.status(500).json({ success: false, error: 'Failed to fetch subjects from Marks App' });
  }
});

// Get chapters for an exam and subject
router.get('/exam/:examId/subject/:subjectId/chapters', async (req, res) => {
  const examId = resolveExamId(req.params.examId);
  const { subjectId } = req.params;
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ success: false, error: 'Token required' });

  const client = getClient(token);
  console.log(`Fetching chapters for exam ${examId}, subject ${subjectId}`);

  try {
    const response = await client.get(`/api/v4/cpyqb/exam/${examId}/subject/${subjectId}?search=&platform=web&limit=100&offset=0`);
    const data = response.data?.data;

    const rawChapters = Array.isArray(data?.chapters)
      ? data.chapters
      : Array.isArray(data?.chapters?.data)
        ? data.chapters.data
        : [];

    console.log(`Successfully fetched ${rawChapters.length} chapters!`);

    const chapters = rawChapters.map(ch => ({
      id: ch._id || ch.id,
      title: ch.title,
      totalQuestions: ch.totalQuestions || 0,
      order: ch.order || 0
    }));

    return res.json({
      success: true,
      subjectTitle: data?.subject?.title || subjectId,
      chapters
    });
  } catch (err) {
    console.error('Error fetching chapters:', err.response?.data || err.message);
    return res.status(500).json({ success: false, error: 'Failed to fetch chapters' });
  }
});

// Get buckets for a chapter
router.get('/exam/:examId/subject/:subjectId/chapter/:chapterId/buckets', async (req, res) => {
  const examId = resolveExamId(req.params.examId);
  const { subjectId, chapterId } = req.params;
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ success: false, error: 'Token required' });

  const client = getClient(token);
  console.log(`Fetching buckets for chapter: ${chapterId}`);

  try {
    const response = await client.get(`/api/v4/cpyqb/exam/${examId}/subject/${subjectId}/chapter/${chapterId}/buckets`);
    const data = response.data?.data;

    let buckets = [];
    if (Array.isArray(data?.buckets)) {
      buckets = data.buckets;
    } else if (Array.isArray(data)) {
      buckets = data;
    } else if (data && typeof data === 'object') {
      buckets = Object.values(data).filter(b => typeof b === 'object' && (b.title || b.name));
    }

    const formattedBuckets = buckets.map(b => ({
      id: b.id || b._id,
      title: b.title || b.name,
      totalQuestions: b.totalQuestions || 0,
      slug: b.slug
    }));

    // Standard official MARKS App bucket categories
    const STANDARD_MARKS_BUCKETS = [
      { id: 'all-pyqs', title: 'All PYQs', slug: 'all-pyqs', isAll: true },
      { id: 'most-relevant', title: 'Most Relevant PYQ-based Qs', slug: 'most-relevant' },
      { id: 'must-do', title: 'Must Do Qs of last 5 Years', slug: 'must-do' },
      { id: 'rank-boosters', title: 'Rank Booster', slug: 'rank-boosters' },
      { id: 'top-numerical', title: 'Top Numerical', slug: 'top-numerical' },
      { id: 'advanced', title: 'Advanced Questions', slug: 'advanced' },
      { id: 'beginner', title: 'Beginner Qs', slug: 'beginner' }
    ];

    // If server returned 0 or 1 bucket, guarantee the full suite of standard MARKS buckets
    if (formattedBuckets.length <= 1) {
      const totalQ = data?.chapter?.totalQuestions || data?.totalQuestions || 0;
      formattedBuckets.length = 0;
      formattedBuckets.push(...STANDARD_MARKS_BUCKETS.map(b => ({
        ...b,
        totalQuestions: b.id === 'all-pyqs' ? totalQ : 0
      })));
    } else {
      // Ensure 'All PYQs' bucket is present at the front
      const hasAll = formattedBuckets.some(b => (b.title || '').toLowerCase().includes('all') || b.id === 'all-pyqs');
      if (!hasAll) {
        formattedBuckets.unshift({
          id: 'all-pyqs',
          title: 'All PYQs',
          totalQuestions: data?.chapter?.totalQuestions || data?.totalQuestions || 0,
          slug: 'all-pyqs',
          isAll: true
        });
      }
    }

    return res.json({
      success: true,
      chapterTitle: data?.chapter?.title || chapterId,
      buckets: formattedBuckets
    });
  } catch (err) {
    console.warn('Error fetching custom buckets; serving standard MARKS buckets:', err.response?.data || err.message);
    const STANDARD_MARKS_BUCKETS = [
      { id: 'all-pyqs', title: 'All PYQs', slug: 'all-pyqs', isAll: true },
      { id: 'most-relevant', title: 'Most Relevant PYQ-based Qs', slug: 'most-relevant' },
      { id: 'must-do', title: 'Must Do Qs of last 5 Years', slug: 'must-do' },
      { id: 'rank-boosters', title: 'Rank Booster', slug: 'rank-boosters' },
      { id: 'top-numerical', title: 'Top Numerical', slug: 'top-numerical' },
      { id: 'advanced', title: 'Advanced Questions', slug: 'advanced' },
      { id: 'beginner', title: 'Beginner Qs', slug: 'beginner' }
    ];
    return res.json({
      success: true,
      chapterTitle: chapterId,
      buckets: STANDARD_MARKS_BUCKETS
    });
  }
});

// Get questions in a bucket (supports 'all-pyqs')
router.get('/exam/:examId/subject/:subjectId/chapter/:chapterId/bucket/:bucketId/questions', async (req, res) => {
  const examId = resolveExamId(req.params.examId);
  const { subjectId, chapterId, bucketId } = req.params;
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ success: false, error: 'Token required' });

  const client = getClient(token);
  console.log(`Fetching questions for chapter: ${chapterId}, bucket: ${bucketId}`);

  try {
    // If 'all-pyqs' requested, attempt direct chapter endpoint or aggregate across buckets
    if (bucketId === 'all-pyqs' || bucketId === 'all') {
      try {
        const url = `/api/v4/cpyqb/exam/${examId}/subject/${subjectId}/chapter/${chapterId}/questions?limit=250&offset=0&platform=web`;
        const response = await client.get(url);
        const data = response.data?.data;
        const questions = Array.isArray(data?.questions)
          ? data.questions
          : Array.isArray(data?.questions?.data)
            ? data.questions.data
            : [];

        if (questions.length > 0) {
          console.log(`Directly fetched ${questions.length} questions for All PYQs`);
          return res.json({
            success: true,
            total: data?.total || questions.length,
            questions
          });
        }
      } catch (e) {
        console.log('Chapter questions endpoint not directly accessible; aggregating across buckets');
      }

      // Aggregate across all buckets for this chapter
      const bRes = await client.get(`/api/v4/cpyqb/exam/${examId}/subject/${subjectId}/chapter/${chapterId}/buckets`);
      const bData = bRes.data?.data;
      let rawBuckets = Array.isArray(bData?.buckets) ? bData.buckets : Array.isArray(bData) ? bData : [];
      const bucketIds = rawBuckets.map(b => b.id || b._id).filter(Boolean);

      const uniqueMap = new Map();
      for (const bId of bucketIds) {
        try {
          const qRes = await client.get(`/api/v4/cpyqb/exam/${examId}/subject/${subjectId}/chapter/${chapterId}/bucket/${bId}/questions?limit=100&offset=0&platform=web`);
          const qs = Array.isArray(qRes.data?.data?.questions) ? qRes.data.data.questions : [];
          for (const q of qs) {
            const id = q._id || q.id || (typeof q === 'string' ? q : null);
            if (id && !uniqueMap.has(id)) {
              uniqueMap.set(id, q);
            }
          }
        } catch (err) {
          // continue to next bucket
        }
      }

      const combinedQuestions = Array.from(uniqueMap.values());
      console.log(`Aggregated ${combinedQuestions.length} unique questions for All PYQs`);
      return res.json({
        success: true,
        total: combinedQuestions.length,
        questions: combinedQuestions
      });
    }

    const url = `/api/v4/cpyqb/exam/${examId}/subject/${subjectId}/chapter/${chapterId}/bucket/${bucketId}/questions?limit=100&offset=0&platform=web`;
    const response = await client.get(url);
    const data = response.data?.data;

    const questions = Array.isArray(data?.questions)
      ? data.questions
      : Array.isArray(data?.questions?.data)
        ? data.questions.data
        : [];

    console.log(`Fetched ${questions.length} questions for bucket ${bucketId}`);

    return res.json({
      success: true,
      total: data?.total || questions.length,
      questions
    });
  } catch (err) {
    console.error('Error fetching bucket questions:', err.response?.data || err.message);
    return res.status(500).json({ success: false, error: 'Failed to fetch bucket questions' });
  }
});

// Batch fetch full question details (with solutions & answer keys)
router.post('/questions/batch', async (req, res) => {
  const { questionIds } = req.body || {};
  if (!Array.isArray(questionIds) || questionIds.length === 0) {
    return res.json({ success: true, total: 0, questions: [] });
  }

  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ success: false, error: 'Token required' });

  const client = getClient(token);
  const results = [];
  const uncachedIds = [];

  for (const qid of questionIds) {
    if (!qid) continue;
    if (questionCache.has(qid)) {
      results.push(questionCache.get(qid));
    } else {
      uncachedIds.push(qid);
    }
  }

  const CHUNK_SIZE = 5;
  for (let i = 0; i < uncachedIds.length; i += CHUNK_SIZE) {
    const chunk = uncachedIds.slice(i, i + CHUNK_SIZE);
    const promises = chunk.map(async (qid) => {
      try {
        const qRes = await client.get(`/api/v4/questions/${qid}`);
        const qData = qRes.data?.data?.question;
        if (qData) {
          questionCache.set(qid, qData);
          return qData;
        }
      } catch (e) {
        console.warn(`Failed to fetch detail for ${qid}`);
        return null;
      }
    });

    const chunkResults = await Promise.all(promises);
    for (const item of chunkResults) {
      if (item) results.push(item);
    }
  }

  return res.json({
    success: true,
    total: results.length,
    questions: results
  });
});

// In-memory cache for proxied images (max 500 images)
const imageCache = new Map();

// High-reliability Image Proxy with multi-CDN fallback, S3 param preservation, & caching
router.get('/proxy-image', async (req, res) => {
  let url = '';
  let token = (typeof req.query.token === 'string' ? req.query.token : '') ||
              req.headers.authorization?.replace('Bearer ', '') || '';

  // Parse from req.originalUrl so AWS S3 presigned query params (&X-Amz-...) are never split or double-decoded
  if (req.originalUrl && req.originalUrl.includes('url=')) {
    const queryIdx = req.originalUrl.indexOf('url=');
    let rest = req.originalUrl.substring(queryIdx + 4);
    const tokenMatch = rest.match(/&token=([^&]*)/);
    if (tokenMatch) {
      if (!token) {
        try {
          token = decodeURIComponent(tokenMatch[1]);
        } catch {
          token = tokenMatch[1];
        }
      }
      rest = rest.slice(0, tokenMatch.index) + rest.slice(tokenMatch.index + tokenMatch[0].length);
    }

    rest = rest.trim();
    if (!/^https?:\/\//i.test(rest)) {
      try {
        url = decodeURIComponent(rest).trim();
      } catch {
        url = rest;
      }
    } else {
      url = rest;
    }
  } else {
    url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  }

  if (!url) return res.status(400).send('URL required');

  // Unescape HTML entities that break AWS S3 presigned URLs (e.g. &amp;Signature -> &Signature)
  url = url
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&')
    .replace(/&quot;/g, '')
    .replace(/&#39;/g, '');

  const MARKS_CDN = 'https://cdn-question-pool.getmarks.app';

  // Resolve relative/protocol-relative URLs against MARKS CDN
  if (url.startsWith('//')) {
    url = `https:${url}`;
  } else if (url.startsWith('/')) {
    url = `${MARKS_CDN}${url}`;
  } else if (url.startsWith('http://')) {
    url = `https://${url.slice(7)}`;
  } else if (!url.startsWith('https://')) {
    url = `${MARKS_CDN}/${url.replace(/^(\.\/)+/, '')}`;
  }

  // Check cache first
  if (imageCache.has(url)) {
    const cached = imageCache.get(url);
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Content-Type', cached.contentType);
    res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    return res.send(cached.buffer);
  }

  // Prepare candidate URLs (primary first; alternative CDN hosts only when not S3-presigned)
  const isSignedUrl = /[?&](X-Amz-Signature|Signature)=/i.test(url);
  const candidateUrls = [url];
  if (!isSignedUrl) {
    if (url.includes('production.getmarks.app')) {
      candidateUrls.push(url.replace('production.getmarks.app', 'cdn-question-pool.getmarks.app'));
      candidateUrls.push(url.replace('production.getmarks.app', 'cdn-assets.getmarks.app'));
    } else if (url.includes('cdn-question-pool.getmarks.app')) {
      candidateUrls.push(url.replace('cdn-question-pool.getmarks.app', 'cdn-assets.getmarks.app'));
      candidateUrls.push(url.replace('cdn-question-pool.getmarks.app', 'production.getmarks.app'));
    } else if (url.includes('cdn-assets.getmarks.app')) {
      candidateUrls.push(url.replace('cdn-assets.getmarks.app', 'cdn-question-pool.getmarks.app'));
      candidateUrls.push(url.replace('cdn-assets.getmarks.app', 'production.getmarks.app'));
    }
  }

  const baseAccept = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';

  for (const candidate of candidateUrls) {
    const isMarksHost = candidate.includes('getmarks.app');
    const headerVariants = [];

    // Only attach MARKS Authorization header to getmarks.app hosts (S3 rejects extra Authorization headers)
    if (token && isMarksHost) {
      headerVariants.push({
        'User-Agent': USER_AGENT,
        'Authorization': `Bearer ${token}`,
        'Referer': 'https://web.getmarks.app/',
        'Origin': 'https://web.getmarks.app',
        'Accept': baseAccept
      });
      headerVariants.push({
        'User-Agent': USER_AGENT,
        'Authorization': `Bearer ${token}`,
        'Accept': baseAccept
      });
    }

    headerVariants.push({
      'User-Agent': USER_AGENT,
      'Referer': 'https://web.getmarks.app/',
      'Origin': 'https://web.getmarks.app',
      'Accept': baseAccept
    });
    headerVariants.push({
      'User-Agent': USER_AGENT,
      'Accept': baseAccept
    });

    for (const hdrs of headerVariants) {
      try {
        const response = await axios.get(candidate, {
          responseType: 'arraybuffer',
          headers: hdrs,
          timeout: 10000
        });

        const contentType = (response.headers['content-type'] || 'image/png').toLowerCase();
        const buffer = Buffer.from(response.data);
        if (buffer.length === 0) continue;

        // Reject XML/HTML/JSON error responses masquerading as HTTP 200
        if (contentType.includes('xml') && !contentType.includes('svg')) continue;
        if (contentType.includes('html') || contentType.includes('json')) continue;
        const headText = buffer.subarray(0, 64).toString('utf8').trim().toLowerCase();
        if (headText.startsWith('<!doctype') || headText.startsWith('<html') || headText.startsWith('<?xml') || headText.startsWith('<error') || headText.startsWith('{"success":false')) {
          continue;
        }

        // Store in memory cache (evict oldest if size >= 500)
        if (imageCache.size >= 500) {
          const firstKey = imageCache.keys().next().value;
          imageCache.delete(firstKey);
        }
        imageCache.set(url, { contentType, buffer });

        res.set('Access-Control-Allow-Origin', '*');
        res.set('Content-Type', contentType);
        res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        return res.send(buffer);
      } catch {
        // Try next header variant or candidate URL
      }
    }
  }

  console.warn(`proxy-image failed for all candidates of: ${url}`);
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'no-store');
  return res.status(404).send('Image failed');
});

// Demo Data
router.get('/demo-data', (req, res) => {
  if (demoData) {
    return res.json({ success: true, data: demoData });
  }
  return res.status(404).json({ success: false, error: 'Demo data not available' });
});

// Mount router under /api, /.netlify/functions/api, and / to handle Vercel & Netlify rewrites
app.use('/api', router);
app.use('/.netlify/functions/api', router);
app.use('/', router);

module.exports = app;
