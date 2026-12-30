const express = require("express");
const path = require("path");

const Listing = require("./models/Listing");
const bcrypt = require("bcryptjs");
const User = require("./models/User");

const jwt = require("jsonwebtoken");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const mongoose = require("mongoose");
const crypto = require("crypto");
const nodemailer = require("nodemailer");
const multer = require("multer");
const cloudinary = require("cloudinary").v2;
const cors = require("cors");


const mailer = nodemailer.createTransport({
    service: "gmail",
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});
const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.use(cors({
    origin: ["http://localhost:5173", "https://dtu-bazaar-frontend-two.vercel.app"],
}));

let dbPromise;
app.use(async (req, res, next) => {
    try {
        dbPromise ||= mongoose.connect(process.env.MONGO_URI);
        await dbPromise;
        next();
    } catch (err) {
        dbPromise = null;
        console.log("DB error:", err.message);
        res.status(500).json({ message: "Database unavailable" });
    }
});

const { rateLimit } = require("express-rate-limit");

const authLimit = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: 10,
    validate: { forwardedHeader: false },
    message: { message: "Too many attempts. Try again in 15 minutes." },
});

app.use(["/signup", "/login", "/verify"], authLimit);
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB
    fileFilter: (req, file, cb) => cb(null, file.mimetype.startsWith("image/")),
});

function uploadPhoto(buffer) {
    return new Promise((resolve, reject) => {
        cloudinary.uploader
            .upload_stream({ folder: "dtubazaar" }, (err, result) =>
                err ? reject(err) : resolve(result.secure_url))
            .end(buffer);
    });
}


function requireValidId(req, res, next) {
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid listing ID" });
    }
    next();
}
function auth(req, res, next) {
    try {
        const token = req.headers.authorization?.split(" ")[1];
        req.userId = jwt.verify(token, process.env.JWT_SECRET).id;
        next();
    } catch {
        res.status(401).json({ message: "Please log in" });
    }
}
app.get("/listings", auth, async (req, res) => {
    const listings = await Listing.find();
    res.json(listings);
});

app.post("/listings", auth, upload.single("photo"), async (req, res) => {
    try {
        const { title, price, description, category, phone } = req.body || {};
        const photoUrl = req.file ? await uploadPhoto(req.file.buffer) : undefined;
        const item = await Listing.create({ title, price, description, category, phone, photoUrl, owner: req.userId });
        res.status(201).json(item);
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

app.put("/listings/:id", auth, async (req, res) => {
    try {
        const item = await Listing.findOneAndUpdate(
            { _id: req.params.id, owner: req.userId },
            { price: req.body.price },
            { returnDocument: "after", runValidators: true }
        );
        if (!item) return res.status(404).json({ message: "Item not found" });
        res.json(item);
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

app.delete("/listings/:id", auth, async (req, res) => {
    try {
        const item = await Listing.findOneAndDelete({ _id: req.params.id, owner: req.userId });
        if (!item) return res.status(404).json({ message: "Item not found" });
        res.json({ message: "Item removed" });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

app.post("/signup", async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!email?.trim().toLowerCase().endsWith("@dtu.ac.in")) {
            return res.status(400).json({ message: "Use your DTU email" });
        }
        if (!password || password.length < 8) {
            return res.status(400).json({ message: "Password needs 8+ characters" });
        }

        const hashed = await bcrypt.hash(password, 10);
        const cleanEmail = email.trim().toLowerCase();
        const old = await User.findOne({ email: cleanEmail });
        if (old?.isVerified) {
            return res.status(400).json({ message: "Email already registered" });
        }

        const otp = String(crypto.randomInt(100000, 1000000));
        const user = old || new User({ email: cleanEmail });
        user.set({
            name, password: hashed, otp: await bcrypt.hash(otp, 10),
            otpExpires: Date.now() + 10 * 60 * 1000, otpTries: 0
        });
        await user.save();

        await mailer.sendMail({
            from: process.env.EMAIL_USER, to: cleanEmail,
            subject: "DTU Bazaar code", text: `Your code is ${otp}. It expires in 10 minutes.`
        });
        res.status(201).json({ message: "Code sent to your email" });

    } catch (err) {
        console.log("Signup error:", err.message);
        if (err.code === 11000) {
            return res.status(400).json({ message: "Email already registered" });
        }
        res.status(400).json({ message: "Signup failed" });
    }
});

app.post("/verify", async (req, res) => {
    try {
        const { email, password, otp } = req.body;
        const user = await User.findOne({ email: email.trim().toLowerCase() });

        if (!user?.otp || user.otpExpires < Date.now() || user.otpTries >= 5) {
            return res.status(400).json({ message: "Sign up again for a new code" });
        }
        user.otpTries += 1;

        const ok = (await bcrypt.compare(password, user.password)) &&
            (await bcrypt.compare(String(otp), user.otp));
        if (ok) user.set({ isVerified: true, otp: undefined, otpExpires: undefined });
        await user.save();

        res.status(ok ? 200 : 400).json({ message: ok ? "Verified" : "Wrong code or password" });
    } catch (err) {
        res.status(400).json({ message: "Verification failed" });
    }
});
app.post("/login", async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = await User.findOne({ email: email.trim().toLowerCase() });
        const ok = user && (await bcrypt.compare(password, user.password));

        if (!ok) return res.status(400).json({ message: "Wrong email or password" });
        if (!user.isVerified) return res.status(403).json({ message: "Verify your email first" });

        const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "7d" });
        res.json({ token });
    } catch (err) {
        console.log("Login error:", err.message);
        res.status(400).json({ message: "Login failed" });
    }
});
module.exports = app;

if (!process.env.VERCEL) {
    app.listen(5000, () => console.log("Running on http://localhost:5000"));
}