const express = require('express');
const router = express.Router();
const axios = require('axios');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { JSDOM } = require('jsdom');

// Authentication middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(403).json({ message: 'Invalid or expired token' });
  }
};

/**
 * Bible API Proxy - Securely fetches Bible verses with premium translation protection
 * POST /api/bible/search
 *
 * Request body:
 * {
 *   reference: "John 3:16",
 *   translation: "niv" | "nlt" | "kjv" (default: "kjv")
 * }
 */
router.post('/search', authenticateToken, async (req, res) => {
  const { reference, translation = 'kjv' } = req.body;
  const userId = req.user.userId;

  try {
    // Validate required fields
    if (!reference) {
      return res.status(400).json({ error: 'Missing required field: reference' });
    }

    // Get user premium status
    const [users] = await db.query(
      'SELECT is_premium FROM users WHERE id = ?',
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isPremium = Boolean(users[0].is_premium);

    // Check if translation requires premium
    const premiumTranslations = ['niv', 'nlt'];
    if (premiumTranslations.includes(translation.toLowerCase()) && !isPremium) {
      return res.status(403).json({
        error: 'Premium translation requires Pro subscription',
        translation: translation,
        requiresPremium: true
      });
    }

    let verseData;

    // Route to appropriate API based on translation
    switch (translation.toLowerCase()) {
      case 'niv':
        verseData = await fetchNIV(reference);
        break;
      case 'nlt':
        verseData = await fetchNLT(reference);
        break;
      case 'kjv':
      default:
        verseData = await fetchKJV(reference);
        break;
    }

    res.json({
      success: true,
      translation: translation.toUpperCase(),
      reference: reference,
      ...verseData
    });

  } catch (error) {
    console.error('Bible API error:', error);
    res.status(500).json({
      error: 'Failed to fetch verse',
      message: error.message
    });
  }
});

/**
 * Fetch NIV translation via RapidAPI
 */
async function fetchNIV(reference) {
  try {
    const parsed = parseReference(reference);

    const response = await axios.get(
      'https://niv-bible.p.rapidapi.com/row',
      {
        params: {
          Book: parsed.book,
          Chapter: parsed.chapter,
          Verse: parsed.verse
        },
        headers: {
          'x-rapidapi-key': process.env.NIV_RAPIDAPI_KEY,
          'x-rapidapi-host': 'niv-bible.p.rapidapi.com'
        }
      }
    );

    if (response.data && response.data.length > 0) {
      const verse = response.data[0];
      return {
        text: verse.Text || verse.text,
        book: verse.Book || parsed.book,
        chapter: verse.Chapter || parsed.chapter,
        verse: verse.Verse || parsed.verse
      };
    } else {
      throw new Error('Verse not found in NIV translation');
    }
  } catch (error) {
    throw new Error(`NIV API error: ${error.message}`);
  }
}

/**
 * Fetch NLT translation via NLT API
 */
async function fetchNLT(reference) {
  try {
    const response = await axios.get(
      'https://api.nlt.to/api/passages',
      {
        params: {
          ref: reference,
          version: 'NLT',
          key: process.env.NLT_API_KEY
        }
      }
    );

    if (response.data) {
      // Parse NLT response (adjust based on actual API response structure)
      return {
        text: response.data.text || response.data.passage,
        reference: response.data.reference || reference
      };
    } else {
      throw new Error('Verse not found in NLT translation');
    }
  } catch (error) {
    throw new Error(`NLT API error: ${error.message}`);
  }
}

/**
 * Fetch KJV translation via free Bible API
 */
async function fetchKJV(reference) {
  try {
    const parsed = parseReference(reference);

    // Using api.bible or similar free KJV API
    // Alternative: https://bible-api.com (free, no auth required)
    const response = await axios.get(
      `https://bible-api.com/${encodeURIComponent(reference)}?translation=kjv`
    );

    if (response.data) {
      return {
        text: response.data.text,
        reference: response.data.reference,
        verses: response.data.verses
      };
    } else {
      throw new Error('Verse not found in KJV translation');
    }
  } catch (error) {
    throw new Error(`KJV API error: ${error.message}`);
  }
}

/**
 * Parse Bible reference into components
 * Example: "John 3:16" => { book: "John", chapter: 3, verse: 16 }
 */
function parseReference(reference) {
  const regex = /^(\d?\s?[A-Za-z]+)\s+(\d+):(\d+)$/;
  const match = reference.match(regex);

  if (!match) {
    throw new Error('Invalid reference format. Use format: "John 3:16"');
  }

  return {
    book: match[1].trim(),
    chapter: parseInt(match[2], 10),
    verse: parseInt(match[3], 10)
  };
}

// =====================================================
// NEW PUBLIC BIBLE API ENDPOINTS (GET)
// =====================================================

/**
 * NIV Bible Verse Endpoint (Premium Translation)
 * GET /api/bible/niv
 *
 * Query Parameters:
 * - book (string) - Book name (e.g., "John", "Philippians", "1 John")
 * - chapter (number) - Chapter number
 * - verse (number) - Starting verse number
 * - endVerse (optional number) - Ending verse for ranges (e.g., "Philippians 4:6-7")
 *
 * Response: { "text": "verse text..." }
 */
router.get('/niv', async (req, res) => {
  const { book, chapter, verse, endVerse } = req.query;

  // 1. VALIDATE INPUT
  if (!book || !chapter || !verse) {
    return res.status(400).json({
      error: 'Missing required parameters: book, chapter, verse'
    });
  }

  // Validate book name
  if (typeof book !== 'string' || book.length > 30 || book.length === 0) {
    return res.status(400).json({
      error: 'Invalid book name'
    });
  }

  // Validate chapter is a number
  const chapterNum = parseInt(chapter);
  if (isNaN(chapterNum) || chapterNum < 1 || chapterNum > 200) {
    return res.status(400).json({
      error: 'Chapter must be a number between 1 and 200'
    });
  }

  // Validate verse is a number
  const verseNum = parseInt(verse);
  if (isNaN(verseNum) || verseNum < 1 || verseNum > 200) {
    return res.status(400).json({
      error: 'Verse must be a number between 1 and 200'
    });
  }

  // Validate endVerse if provided
  let endVerseNum = verseNum;
  if (endVerse) {
    endVerseNum = parseInt(endVerse);
    if (isNaN(endVerseNum) || endVerseNum < verseNum || endVerseNum > 200) {
      return res.status(400).json({
        error: 'Invalid verse range'
      });
    }
  }

  try {
    // 2. GET API KEY FROM ENVIRONMENT
    const rapidApiKey = process.env.RAPIDAPI_KEY;
    if (!rapidApiKey) {
      console.error('RAPIDAPI_KEY not configured');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    // 3. FETCH VERSES FROM RAPIDAPI
    let allVerses = [];

    // Handle verse ranges (e.g., verses 6-7)
    for (let v = verseNum; v <= endVerseNum; v++) {
      const url = `https://niv-bible.p.rapidapi.com/row?Book=${encodeURIComponent(book)}&Chapter=${chapterNum}&Verse=${v}`;

      const response = await fetch(url, {
        headers: {
          'x-rapidapi-key': rapidApiKey,
          'x-rapidapi-host': 'niv-bible.p.rapidapi.com',
          'Accept': 'application/json'
        }
      });

      if (!response.ok) {
        throw new Error(`RapidAPI returned ${response.status}`);
      }

      const data = await response.json();
      const verseData = Array.isArray(data) ? data : [data];
      allVerses.push(...verseData);
    }

    // 4. EXTRACT TEXT FROM NIV API STRUCTURE
    // NIV API returns: { "Text": { "21888": "actual verse text" } }
    const verseTexts = allVerses.map(verseData => {
      if (verseData.Text && typeof verseData.Text === 'object') {
        const textValues = Object.values(verseData.Text);
        return textValues.length > 0 ? textValues[0] : '';
      }
      return verseData.verse || verseData.text || verseData.content || '';
    }).filter(Boolean);

    if (verseTexts.length === 0) {
      return res.status(404).json({ error: 'Verse not found' });
    }

    // 5. COMBINE AND CLEAN TEXT
    const combinedText = verseTexts.join(' ')
      .replace(/[""]/g, '"')  // Normalize smart quotes
      .replace(/['']/g, "'"); // Normalize smart apostrophes

    // 6. RETURN PROCESSED TEXT
    res.json({ text: combinedText });

  } catch (error) {
    console.error('NIV API Error:', error);
    res.status(500).json({ error: 'Failed to fetch NIV verse' });
  }
});

/**
 * NLT Bible Verse Endpoint (Premium Translation)
 * GET /api/bible/nlt
 *
 * Query Parameters:
 * - reference (string) - Full reference (e.g., "John 3:16", "Philippians 4:6-7")
 *
 * Response: { "text": "verse text..." }
 */
router.get('/nlt', async (req, res) => {
  const { reference } = req.query;

  // 1. VALIDATE INPUT
  if (!reference) {
    return res.status(400).json({ error: 'Missing reference parameter' });
  }

  // Validate reference format
  if (typeof reference !== 'string' || reference.length > 50 || reference.length === 0) {
    return res.status(400).json({ error: 'Invalid reference length' });
  }

  // Basic pattern validation
  if (!/^[\w\s]+\d+:\d+(-\d+)?$/.test(reference)) {
    return res.status(400).json({
      error: 'Invalid reference format. Use format like "John 3:16" or "Philippians 4:6-7"'
    });
  }

  try {
    // 2. GET API KEY FROM ENVIRONMENT
    const nltApiKey = process.env.NLT_API_KEY;
    if (!nltApiKey) {
      console.error('NLT_API_KEY not configured');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    // 3. FORMAT REFERENCE FOR NLT API
    // Convert "John 3:16" to "John.3.16"
    const formattedRef = reference
      .replace(/\s+/g, '.')
      .replace(/:/g, '.');

    // 4. FETCH FROM NLT API
    const url = `https://api.nlt.to/api/passages?ref=${encodeURIComponent(formattedRef)}&version=NLT&key=${nltApiKey}`;

    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`NLT API returned ${response.status}`);
    }

    // 5. PARSE HTML RESPONSE
    const html = await response.text();
    const dom = new JSDOM(html);
    const doc = dom.window.document;

    // Find verse content in <verse_export> tags
    const verseExports = doc.querySelectorAll('verse_export');

    if (verseExports.length === 0) {
      return res.status(404).json({ error: 'Verse not found' });
    }

    // 6. EXTRACT AND CLEAN TEXT
    let cleanedText = '';

    verseExports.forEach((verseExport) => {
      const clone = verseExport.cloneNode(true);

      // Remove unwanted elements
      clone.querySelectorAll('.vn').forEach(vn => vn.remove());              // Verse numbers
      clone.querySelectorAll('.chapter-number').forEach(cn => cn.remove());  // Chapter numbers
      clone.querySelectorAll('.subhead').forEach(sh => sh.remove());         // Subheadings
      clone.querySelectorAll('h3, h4').forEach(h => h.remove());             // Headers
      clone.querySelectorAll('.psa-title').forEach(pt => pt.remove());       // Psalm titles
      clone.querySelectorAll('.tn').forEach(tn => tn.remove());              // Footnote text
      clone.querySelectorAll('.a-tn').forEach(a => a.remove());              // Footnote markers

      const text = clone.textContent?.trim() || '';
      if (text) cleanedText += text + ' ';
    });

    // 7. FINAL CLEANUP
    cleanedText = cleanedText
      .replace(/\s+/g, ' ')    // Normalize whitespace
      .replace(/[""]/g, '"')   // Normalize smart quotes
      .replace(/['']/g, "'")   // Normalize smart apostrophes
      .trim();

    if (!cleanedText) {
      return res.status(404).json({ error: 'No verse text found' });
    }

    // 8. RETURN PROCESSED TEXT
    res.json({ text: cleanedText });

  } catch (error) {
    console.error('NLT API Error:', error);
    res.status(500).json({ error: 'Failed to fetch NLT verse' });
  }
});

module.exports = router;
