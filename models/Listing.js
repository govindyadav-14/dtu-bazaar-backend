const mongoose = require("mongoose");

const listingSchema = new mongoose.Schema(
    {
        title: { type: String, required: true },
        price: { type: Number, required: true, min: 0 },
        owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        description: { type: String, maxlength: 300 },
        category: {
            type: String,
            enum: ["Books", "Lab gear", "Electronics", "Cycles", "Hostel", "Other"],
            default: "Other",
        },
        phone: { type: String, required: true, match: /^[6-9]\d{9}$/ },
        photoUrl: { type: String },
        status: { type: String, enum: ["available", "sold"], default: "available" },
    },
    { timestamps: true }
);

module.exports = mongoose.model("Listing", listingSchema);