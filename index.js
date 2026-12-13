import express from 'express';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import cors from 'cors';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import fs from 'fs';

dotenv.config();
const app = express();

app.use(cors());

// 1. Express ki Payload Limit 10MB tak badha di gayi hai
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// 2. Cloudinary Setup
cloudinary.config({ 
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME, 
  api_key: process.env.CLOUDINARY_API_KEY, 
  api_secret: process.env.CLOUDINARY_API_SECRET 
});

// 3. Multer Setup (File Size 10MB aur Sirf Images allowed)
const upload = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPG, PNG, WEBP) are allowed!'), false);
    }
  }
});

// 4. Database Connection
if (process.env.MONGO_URI) {
  mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('✅ Database Connected Successfully!'))
    .catch((err) => console.error('❌ Database Error:', err));
}

// ==========================================
// 4.5 MONGODB SCHEMA FOR USER HISTORY
// ==========================================
const analysisSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  originalImage: String,
  editedImage: String,
  scores: {
    isolation: String,
    color: String,
    sharpness: String
  },
  analysis: String,
  improvements: [
    {
      title: String,
      tip: String
    }
  ],
  createdAt: { type: Date, default: Date.now }
});

const Analysis = mongoose.model('Analysis', analysisSchema);

// ==========================================
// 5. MAIN ROUTE (Direct REST API Method)
// ==========================================
app.post('/upload', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided!" });
    }

    console.log("📸 Photo received, processing started...");

    const cloudinaryResult = await cloudinary.uploader.upload(req.file.path);
    const imageAsBase64 = fs.readFileSync(req.file.path, 'base64');
    
    const fullPrompt = `
    You are an expert professional photography judge. 
    Analyze the provided image and evaluate it technically.
    Return ONLY a JSON object with this exact structure (no markdown, no other text):
    {
      "scores": {
        "isolation": "X/10",
        "color": "X/10",
        "sharpness": "X/10"
      },
      "analysis": "Provide a 2 to 3 sentence overall verdict and technical analysis of the image.",
      "improvements": [
        { "title": "Lighting/Exposure", "tip": "Specific actionable advice here." },
        { "title": "Composition", "tip": "Specific actionable advice here." },
        { "title": "Color Grading", "tip": "Specific actionable advice here." }
      ]
    }`;

    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${process.env.GEMINI_API_KEY}`;
    const requestBody = {
      contents: [
        {
          parts: [
            { text: fullPrompt },
            { 
              inline_data: { 
                mime_type: req.file.mimetype, 
                data: imageAsBase64 
              } 
            }
          ]
        }
      ]
    };

    const apiResponse = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    });

    const data = await apiResponse.json();

    if (!apiResponse.ok) {
       console.error("❌ Google API Direct Error:", data);
       throw new Error(JSON.stringify(data));
    }

    const text = data.candidates[0].content.parts[0].text;
    const cleanText = text.replace(/```json/g, '').replace(/```/g, '').trim();
    const feedback = JSON.parse(cleanText);

    // CLOUDINARY AI ENHANCEMENT
    const editedImageUrl = cloudinary.url(cloudinaryResult.public_id, {
      transformation: [
        { effect: "improve" },
        { effect: "sharpen:100" },
        { effect: "vibrance:30" }
      ]
    });

    feedback.originalImage = cloudinaryResult.secure_url;
    feedback.editedImage = editedImageUrl;

    // ==========================================
    // SAVE TO MONGODB (Agar user logged in hai)
    // ==========================================
    const userId = req.body.userId;
    if (userId && mongoose.connection.readyState === 1) {
      try {
        await Analysis.create({
          userId,
          originalImage: feedback.originalImage,
          editedImage: feedback.editedImage,
          scores: feedback.scores,
          analysis: feedback.analysis,
          improvements: feedback.improvements
        });
        console.log(`💾 Saved analysis to history for user: ${userId}`);
      } catch (dbErr) {
        console.error("⚠️ History save failed (sending result anyway):", dbErr);
      }
    }

    console.log("✅ Analysis Complete! Sending to frontend...");
    res.json(feedback);

  } catch (error) {
    console.error("❌ Error during analysis:", error);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
  }
});

// ==========================================
// 6. USER HISTORY ROUTE
// ==========================================
app.get('/history/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const history = await Analysis.find({ userId })
      .sort({ createdAt: -1 })
      .limit(20);
    res.json(history);
  } catch (error) {
    console.error("❌ History fetch error:", error);
    res.status(500).json({ error: "Failed to fetch history" });
  }
});

// Server ko zinda rakhne ke liye Ping route
app.get('/ping', (req, res) => {
  res.status(200).json({ message: "Server is awake and running!" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));