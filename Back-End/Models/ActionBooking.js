const mongoose = require("mongoose");

// ==================== STATUS TRACKING SUB-SCHEMA ====================
const StatusTrackingSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["Pending", "Confirmed", "CheckIn", "CheckedOut"],
      required: true,
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "UserLoginSchema",
      default: null,
    },
    notes: {
      type: String,
      default: "",
    },
  },
  { _id: false }
);

const ActionBookingSchema = new mongoose.Schema({
  bookingNumber: {
    type: String,
    unique: true,
    trim: true,
  },
  customerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "UserLoginSchema",
    required: true,
  },
  approverId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "UserLoginSchema",
  },
  unitPrice: {
    type: Number,
    default: 0,
  },
  totalPrice: {
    type: Number,
    default: 0,
  },
  isWeekend: {
    type: Boolean,
    default: false,
  },
  weekdaysPrice: {
    type: Number,
    default: 0,
  },
  weekendPrice: {
    type: Number,
    default: 0,
  },
  weekdaysBreakfastPrice: {
    type: Number,
    default: 0,
  },
  weekendBreakfastPrice: {
    type: Number,
    default: 0,
  },
  setdefault: {
    type: Boolean,
    default: false,
  },

  bookingItemId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    refPath: "bookingItemModel",
  },
  actualNumberGuest: {
    type: Number,
    default: 0,
  },

  // ============================================================
  // ✅ BAGONG FIELDS: Total Adult & Total Child
  //    - totalAdult: bilang ng mga adult guests
  //    - totalChild: bilang ng mga bata (child guests)
  // ============================================================
  totalAdult: {
    type: Number,
    default: 0,
    min: 0,
  },

  totalChild: {
    type: Number,
    default: 0,
    min: 0,
  },
  possibleTotalAdult: {
    type: Number,
    default: 0,
    min: 0,
  },

  possibleTotalChildren: {
    type: Number,
    default: 0,
    min: 0,
  },

  bookingItemModel: {
    type: String,
    required: true,
    enum: ["Accommodation", "Service", "Activity", "Rental"],
  },
  status: {
    type: String,
    enum: ["Pending", "Confirmed", "Rejected", "Cancelled", "waiting", "Paid", "CheckedOut", "CheckIn"],
    default: "Pending",
  },

  statusTracking: {
    type: [StatusTrackingSchema],
    default: [],
  },

  isWalkin: {
    type: Boolean,
    default: false,
  },

  isDone: {
    type: Boolean,
    default: false,
  },

  checkIn: {
    type: Date,
    default: Date.now,
  },

  checkOut: {
    type: Date,
    default: null,
  },

  // ============================================================
  // ✅ BAGONG FIELDS: Actual Check-In / Check-Out Time
  //    - checkInTime: timestamp kapag nag-CheckIn
  //    - checkOutTime: timestamp kapag nag-CheckedOut
  // ============================================================
  checkInTime: {
    type: Date,
    default: null,
  },

  checkOutTime: {
    type: Date,
    default: null,
  },

  expected_stay: {
    type: Number,
    default: 1,
  },

  created_at: {
    type: Date,
    default: Date.now,
  },
});

// ==================== INDEX: Prevent Duplicate Bookings ====================

ActionBookingSchema.index(
  { customerId: 1, bookingItemId: 1 },
  {
    unique: true,
    name: "unique_customer_bookingItem",
    partialFilterExpression: {
      status: { $in: ["Pending", "Confirmed", "waiting", "Paid"] },
    },
  }
);

// ==================== CONSTANTS ====================

// ✅ Statuses na ise-save sa statusTracking
const TRACKABLE_STATUSES = ["Pending", "Confirmed", "CheckIn", "CheckedOut"];

// ==================== HELPER: Auto-Detect & Push Status ====================

/**
 * Awtomatikong nag-detect at nag-save ng status sa statusTracking.
 * Middleware na ang bahala — hindi mo na kailangan manually i-push.
 */
const autoTrackStatus = (doc, newStatus, changedBy = null, notes = "") => {
  if (!TRACKABLE_STATUSES.includes(newStatus)) return;

  if (!doc.statusTracking) doc.statusTracking = [];

  const lastEntry = doc.statusTracking[doc.statusTracking.length - 1];

  // Iwasan ang duplicate consecutive status
  if (lastEntry && lastEntry.status === newStatus) return;

  doc.statusTracking.push({
    status: newStatus,
    changedAt: new Date(),
    changedBy: changedBy || null,
    notes: notes || `Auto-tracked: ${newStatus}`,
  });
};

// ==================== ✅ HELPER: Auto-Set Check-In / Check-Out Time ====================

/**
 * Awtomatikong nagseset ng timestamp sa checkInTime / checkOutTime
 * base sa status change.
 *
 * @param {Object} doc - ActionBooking document
 * @param {String} newStatus - Bagong status (CheckIn, CheckedOut, etc.)
 * @param {String} prevStatus - Dating status (para ma-detect kung nagbago)
 */
const autoSetCheckInOutTime = (doc, newStatus, prevStatus = null) => {
  // ✅ CHECK-IN TIME — kapag nag-change to "CheckIn"
  if (newStatus === "CheckIn" && prevStatus !== "CheckIn") {
    if (!doc.checkInTime) {
      doc.checkInTime = new Date();
      console.log(
        `✅ [ActionBooking] checkInTime set to ${doc.checkInTime.toISOString()} for ${doc.bookingNumber}`
      );
    }
  }

  // ✅ CHECK-OUT TIME — kapag nag-change to "CheckedOut"
  if (newStatus === "CheckedOut" && prevStatus !== "CheckedOut") {
    if (!doc.checkOutTime) {
      doc.checkOutTime = new Date();
      console.log(
        `✅ [ActionBooking] checkOutTime set to ${doc.checkOutTime.toISOString()} for ${doc.bookingNumber}`
      );
    }
  }
};

// ==================== ✅ HELPER: Auto-Compute Guest Counts ====================

/**
 * Awtomatikong kinokompute ang actualNumberGuest base sa totalAdult + totalChild.
 * Nag-a-update lang kapag may binago sa totalAdult o totalChild.
 *
 * @param {Object} doc - ActionBooking document
 */
const autoComputeGuestCount = (doc) => {
  if (doc.isModified("totalAdult") || doc.isModified("totalChild")) {
    const adult = doc.totalAdult || 0;
    const child = doc.totalChild || 0;
    doc.actualNumberGuest = adult + child;
    console.log(
      `✅ [ActionBooking] actualNumberGuest set to ${doc.actualNumberGuest} (Adult: ${adult}, Child: ${child}) for ${doc.bookingNumber || "(new)"}`
    );
  }
};

// ==================== PRE-VALIDATE HOOK ====================

ActionBookingSchema.pre("validate", function (next) {
  if (!this.bookingNumber) {
    const now = new Date();

    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");

    const random = Math.random()
      .toString(36)
      .substring(2, 7)
      .toUpperCase();

    this.bookingNumber = `BOOK-${yyyy}${mm}${dd}-${random}`;
  }

  if (this.checkIn && this.expected_stay) {
    const checkInDate = new Date(this.checkIn);
    checkInDate.setDate(checkInDate.getDate() + parseInt(this.expected_stay));
    this.checkOut = checkInDate;
  }

  // ============================================================
  // ✅ VALIDATION: Prevent negative guest counts
  // ============================================================
  if ((this.totalAdult || 0) < 0 || (this.totalChild || 0) < 0) {
    return next(
      new Error("totalAdult and totalChild must be non-negative")
    );
  }

  // ============================================================
  // ✅ AUTO-COMPUTE: actualNumberGuest = totalAdult + totalChild
  //    (only if totalAdult/totalChild were explicitly provided/modified)
  // ============================================================
  autoComputeGuestCount(this);

  next();
});

// ==================== PRE-SAVE HOOK ====================

ActionBookingSchema.pre("save", async function (next) {
  try {
    // ✅ AUTO-TRACK — bagong document
    if (this.isNew && TRACKABLE_STATUSES.includes(this.status)) {
      autoTrackStatus(this, this.status, this.approverId, "Initial booking");
    }

    // ✅ AUTO-TRACK — kapag na-modify ang status
    if (!this.isNew && this.isModified("status")) {
      autoTrackStatus(
        this,
        this.status,
        this.approverId,
        `Status changed to ${this.status}`
      );
    }

    // ============================================================
    // ✅ AUTO-SET CHECK-IN / CHECK-OUT TIME
    //    Base sa status change
    // ============================================================
    if (this.isNew) {
      // ✅ Bagong document — i-check kung CheckIn/CheckedOut agad
      autoSetCheckInOutTime(this, this.status, null);
    } else if (this.isModified("status")) {
      // ✅ Existing document — i-check ang dating status
      //    Para ma-detect kung nag-change to CheckIn/CheckedOut
      const prevStatus = this.$__.priorDoc?.status || null;
      autoSetCheckInOutTime(this, this.status, prevStatus);
    }

    if (!this.isNew && !this.isModified("customerId") && !this.isModified("bookingItemId")) {
      return next();
    }

    const allowedRebookStatuses = ["Cancelled", "Rejected"];
    if (!this.isNew && allowedRebookStatuses.includes(this.status)) {
      return next();
    }

    if (!this.customerId || !this.bookingItemId) {
      return next();
    }

    const existingBooking = await this.constructor.findOne({
      customerId: this.customerId,
      bookingItemId: this.bookingItemId,
      status: { $in: ["Pending", "Confirmed", "waiting", "Paid"] },
      _id: { $ne: this._id },
    });

    if (existingBooking) {
      const error = new Error(
        `Duplicate booking: Customer already has an active booking for this item ` +
        `(Booking: ${existingBooking.bookingNumber}, Status: ${existingBooking.status})`
      );
      error.name = "DuplicateBookingError";
      error.code = "DUPLICATE_BOOKING";
      error.existingBooking = {
        _id: existingBooking._id,
        bookingNumber: existingBooking.bookingNumber,
        status: existingBooking.status,
        createdAt: existingBooking.created_at,
      };
      return next(error);
    }

    next();
  } catch (error) {
    console.error("❌ [ActionBooking pre-save] Duplicate check error:", error);
    next(error);
  }
});

// ==================== HELPER: Get Accommodation Model ====================

const getAccommodationModel = () => {
  try {
    return mongoose.model("Accommodation");
  } catch (e) {
    try {
      return require("./Accommodation");
    } catch (err) {
      console.warn("⚠️ [ActionBooking] Accommodation model not found");
      return null;
    }
  }
};

const getBillingHistoryModel = () => {
  try {
    return mongoose.model("BillingHistory");
  } catch (e) {
    try {
      return require("./BillingHistory");
    } catch (err) {
      console.warn("⚠️ [ActionBooking] BillingHistory model not found");
      return null;
    }
  }
};

// ==================== HELPER: Set Accommodation Available ====================

const setAccommodationAvailable = async (accommodationId, bookingNumber, status) => {
  const Accommodation = getAccommodationModel();
  if (!Accommodation) return;

  const result = await Accommodation.updateOne(
    {
      _id: accommodationId,
      status: { $nin: ["available", "maintenance"] },
    },
    { $set: { status: "available" } }
  );

  if (result.modifiedCount > 0) {
    console.log(
      `✅ [ActionBooking] Accommodation ${accommodationId} set to "available" (status: ${status})`,
      { bookingNumber }
    );
  }
};

// ==================== HELPER: Set Accommodation Not Available ====================

const setAccommodationNotAvailable = async (accommodationId, bookingNumber, transactionId = null) => {
  const Accommodation = getAccommodationModel();
  if (!Accommodation) return;

  const result = await Accommodation.updateOne(
    {
      _id: accommodationId,
      status: { $nin: ["not available", "maintenance"] },
    },
    { $set: { status: "not available" } }
  );

  if (result.modifiedCount > 0) {
    console.log(
      `✅ [ActionBooking] Accommodation ${accommodationId} set to "not available" (status: Confirmed)`,
      { bookingNumber, transactionId }
    );
  }
};

// ==================== POST-SAVE HOOK ====================

ActionBookingSchema.post("save", async function (doc, next) {
  try {
    if (doc.bookingItemModel !== "Accommodation") return next();
    if (!doc.bookingItemId) return next();

    const accommodationId = doc.bookingItemId.toString();

    const availableStatuses = ["CheckedOut", "Cancelled", "Rejected"];
    if (availableStatuses.includes(doc.status)) {
      await setAccommodationAvailable(accommodationId, doc.bookingNumber, doc.status);
      return next();
    }

    if (doc.status === "Confirmed") {
      const BillingHistory = getBillingHistoryModel();
      if (!BillingHistory) return next();

      const existingBilling = await BillingHistory.findOne({
        "bookings.bookingItemId": accommodationId,
        "bookings.bookingItemModel": "Accommodation",
      }).select("_id transactionId");

      if (existingBilling) {
        await setAccommodationNotAvailable(
          accommodationId,
          doc.bookingNumber,
          existingBilling.transactionId
        );
      }
    }

    next();
  } catch (error) {
    console.error("❌ [ActionBooking post-save] Error:", error);
    next();
  }
});

// ==================== PRE findOneAndUpdate HOOK ====================

ActionBookingSchema.pre("findOneAndUpdate", async function (next) {
  try {
    const update = this.getUpdate();
    const query = this.getQuery();

    // ============================================================
    // ✅ AUTO-COMPUTE actualNumberGuest kapag totalAdult/totalChild
    //    ang binago via findOneAndUpdate
    // ============================================================
    const updatedAdult =
      update.totalAdult ?? update.$set?.totalAdult ?? null;
    const updatedChild =
      update.totalChild ?? update.$set?.totalChild ?? null;

    if (updatedAdult !== null || updatedChild !== null) {
      const guestDoc = await this.model
        .findOne(query)
        .select("totalAdult totalChild");

      const finalAdult = updatedAdult ?? guestDoc?.totalAdult ?? 0;
      const finalChild = updatedChild ?? guestDoc?.totalChild ?? 0;

      if (!update.$set) update.$set = {};
      update.$set.actualNumberGuest = finalAdult + finalChild;
    }

    // ✅ AUTO-TRACK — kapag may update sa status
    const newStatus = update.status || update.$set?.status;

    if (newStatus && TRACKABLE_STATUSES.includes(newStatus)) {
      const currentDoc = await this.model
        .findOne(query)
        .select("status statusTracking approverId");

      if (currentDoc) {
        const lastEntry =
          currentDoc.statusTracking?.[currentDoc.statusTracking.length - 1];

        // Iwasan ang duplicate consecutive status
        if (!lastEntry || lastEntry.status !== newStatus) {
          const trackingEntry = {
            status: newStatus,
            changedAt: new Date(),
            changedBy: update.approverId || update.$set?.approverId || null,
            notes: `Auto-tracked: ${newStatus}`,
          };

          if (!update.$push) update.$push = {};
          update.$push.statusTracking = trackingEntry;
        }

        // ============================================================
        // ✅ AUTO-SET CHECK-IN / CHECK-OUT TIME
        //    Base sa status change (findOneAndUpdate)
        // ============================================================
        if (newStatus === "CheckIn" && currentDoc.status !== "CheckIn") {
          if (!update.$set) update.$set = {};
          if (!update.$set.checkInTime) {
            update.$set.checkInTime = new Date();
            console.log(
              `✅ [findOneAndUpdate] checkInTime set for status change to CheckIn`
            );
          }
        }

        if (newStatus === "CheckedOut" && currentDoc.status !== "CheckedOut") {
          if (!update.$set) update.$set = {};
          if (!update.$set.checkOutTime) {
            update.$set.checkOutTime = new Date();
            console.log(
              `✅ [findOneAndUpdate] checkOutTime set for status change to CheckedOut`
            );
          }
        }
      }
    }

    const customerId = update.customerId || update.$set?.customerId;
    const bookingItemId = update.bookingItemId || update.$set?.bookingItemId;

    if (!customerId && !bookingItemId) {
      return next();
    }

    const currentDoc = await this.model.findOne(query).select("customerId bookingItemId status _id");

    if (!currentDoc) {
      return next();
    }

    const finalCustomerId = customerId || currentDoc.customerId;
    const finalBookingItemId = bookingItemId || currentDoc.bookingItemId;

    if (!finalCustomerId || !finalBookingItemId) {
      return next();
    }

    const existingBooking = await this.model.findOne({
      customerId: finalCustomerId,
      bookingItemId: finalBookingItemId,
      status: { $in: ["Pending", "Confirmed", "waiting", "Paid"] },
      _id: { $ne: currentDoc._id },
    });

    if (existingBooking) {
      const error = new Error(
        `Duplicate booking: Customer already has an active booking for this item ` +
        `(Booking: ${existingBooking.bookingNumber}, Status: ${existingBooking.status})`
      );
      error.name = "DuplicateBookingError";
      error.code = "DUPLICATE_BOOKING";
      error.existingBooking = {
        _id: existingBooking._id,
        bookingNumber: existingBooking.bookingNumber,
        status: existingBooking.status,
        createdAt: existingBooking.created_at,
      };
      return next(error);
    }

    next();
  } catch (error) {
    console.error("❌ [ActionBooking pre-findOneAndUpdate] Duplicate check error:", error);
    next(error);
  }
});

// ==================== POST findOneAndUpdate HOOK ====================

ActionBookingSchema.post("findOneAndUpdate", async function (doc, next) {
  try {
    if (!doc) return next();
    if (doc.bookingItemModel !== "Accommodation") return next();
    if (!doc.bookingItemId) return next();

    const accommodationId = doc.bookingItemId.toString();

    const availableStatuses = ["CheckedOut", "Cancelled", "Rejected"];
    if (availableStatuses.includes(doc.status)) {
      await setAccommodationAvailable(accommodationId, doc.bookingNumber, doc.status);
      return next();
    }

    if (doc.status === "Confirmed") {
      const BillingHistory = getBillingHistoryModel();
      if (!BillingHistory) return next();

      const existingBilling = await BillingHistory.findOne({
        "bookings.bookingItemId": accommodationId,
        "bookings.bookingItemModel": "Accommodation",
      }).select("_id transactionId");

      if (existingBilling) {
        await setAccommodationNotAvailable(
          accommodationId,
          doc.bookingNumber,
          existingBilling.transactionId
        );
      }
    }

    next();
  } catch (error) {
    console.error("❌ [ActionBooking findOneAndUpdate] Error:", error);
    next();
  }
});

// ==================== STATIC METHOD: Check Duplicate ====================

ActionBookingSchema.statics.checkDuplicate = async function (customerId, bookingItemId, excludeId = null) {
  try {
    if (!customerId || !bookingItemId) {
      return { isDuplicate: false, existingBooking: null };
    }

    const query = {
      customerId,
      bookingItemId,
      status: { $in: ["Pending", "Confirmed", "waiting", "Paid"] },
    };

    if (excludeId) {
      query._id = { $ne: excludeId };
    }

    const existingBooking = await this.findOne(query)
      .select("_id bookingNumber status created_at customerId bookingItemId")
      .lean();

    return {
      isDuplicate: !!existingBooking,
      existingBooking: existingBooking || null,
    };
  } catch (error) {
    console.error("❌ [checkDuplicate] Error:", error);
    throw error;
  }
};

// ==================== STATIC METHOD: Update Status with Tracking ====================

/**
 * I-update ang status at awtomatikong mag-log sa statusTracking.
 * ✅ Auto-set din ng checkInTime / checkOutTime.
 */
ActionBookingSchema.statics.updateStatusWithTracking = async function (
  bookingId,
  newStatus,
  changedBy = null,
  notes = ""
) {
  try {
    const booking = await this.findById(bookingId);
    if (!booking) {
      throw new Error("Booking not found");
    }

    const prevStatus = booking.status;
    booking.status = newStatus;

    if (TRACKABLE_STATUSES.includes(newStatus)) {
      booking.approverId = changedBy || booking.approverId;
      // Ang pre-save hook ay mag-a-add ng tracking entry
    }

    // ✅ AUTO-SET CHECK-IN / CHECK-OUT TIME
    if (newStatus === "CheckIn" && prevStatus !== "CheckIn") {
      if (!booking.checkInTime) {
        booking.checkInTime = new Date();
        console.log(
          `✅ [updateStatusWithTracking] checkInTime set for ${booking.bookingNumber}`
        );
      }
    }

    if (newStatus === "CheckedOut" && prevStatus !== "CheckedOut") {
      if (!booking.checkOutTime) {
        booking.checkOutTime = new Date();
        console.log(
          `✅ [updateStatusWithTracking] checkOutTime set for ${booking.bookingNumber}`
        );
      }
    }

    await booking.save();
    return booking;
  } catch (error) {
    console.error("❌ [updateStatusWithTracking] Error:", error);
    throw error;
  }
};

// ==================== STATIC METHOD: Set Guest Counts ====================

/**
 * Convenience method para i-set ang totalAdult at totalChild,
 * at awtomatikong i-update ang actualNumberGuest.
 *
 * @param {String|ObjectId} bookingId - ID ng booking
 * @param {Number} totalAdult - Bilang ng adult guests
 * @param {Number} totalChild - Bilang ng child guests
 * @returns {Object} Updated booking document
 */
ActionBookingSchema.statics.setGuestCounts = async function (
  bookingId,
  totalAdult,
  totalChild
) {
  try {
    if (totalAdult < 0 || totalChild < 0) {
      throw new Error("totalAdult and totalChild must be non-negative");
    }

    const booking = await this.findByIdAndUpdate(
      bookingId,
      {
        $set: {
          totalAdult,
          totalChild,
          actualNumberGuest: totalAdult + totalChild,
        },
      },
      { new: true, runValidators: true }
    );

    if (!booking) {
      throw new Error("Booking not found");
    }

    console.log(
      `✅ [setGuestCounts] Booking ${booking.bookingNumber} updated — Adult: ${totalAdult}, Child: ${totalChild}, Total: ${totalAdult + totalChild}`
    );

    return booking;
  } catch (error) {
    console.error("❌ [setGuestCounts] Error:", error);
    throw error;
  }
};

// ==================== STATIC METHOD: Manual Sync (Confirmed → not available) ====================

ActionBookingSchema.statics.syncAccommodationStatus = async function () {
  try {
    const BillingHistory = getBillingHistoryModel();
    const Accommodation = getAccommodationModel();
    if (!BillingHistory || !Accommodation) {
      return { success: false, message: "Required models not found" };
    }

    const actionBookings = await this.find({
      bookingItemModel: "Accommodation",
      status: "Confirmed",
    }).select("bookingItemId bookingNumber status");

    const accommodationIds = new Set();
    actionBookings.forEach((b) => {
      if (b.bookingItemId) {
        accommodationIds.add(b.bookingItemId.toString());
      }
    });

    if (accommodationIds.size === 0) {
      console.log("ℹ️ [syncAccommodationStatus] No confirmed accommodations found");
      return { success: true, updatedCount: 0 };
    }

    const billings = await BillingHistory.find({
      "bookings.bookingItemId": { $in: Array.from(accommodationIds) },
      "bookings.bookingItemModel": "Accommodation",
    }).select("bookings.bookingItemId");

    const accommodationIdsInBilling = new Set();
    billings.forEach((billing) => {
      billing.bookings.forEach((b) => {
        if (
          b.bookingItemModel === "Accommodation" &&
          b.bookingItemId &&
          accommodationIds.has(b.bookingItemId.toString())
        ) {
          accommodationIdsInBilling.add(b.bookingItemId.toString());
        }
      });
    });

    if (accommodationIdsInBilling.size === 0) {
      console.log("ℹ️ [syncAccommodationStatus] No confirmed accommodations in BillingHistory");
      return { success: true, updatedCount: 0 };
    }

    const result = await Accommodation.updateMany(
      {
        _id: { $in: Array.from(accommodationIdsInBilling) },
        status: { $nin: ["not available", "maintenance"] },
      },
      { $set: { status: "not available" } }
    );

    console.log(
      `✅ [syncAccommodationStatus] Updated ${result.modifiedCount}/${accommodationIdsInBilling.size} accommodation(s)`
    );

    return {
      success: true,
      updatedCount: result.modifiedCount,
      totalFound: accommodationIdsInBilling.size,
    };
  } catch (error) {
    console.error("❌ [syncAccommodationStatus] Error:", error);
    throw error;
  }
};

// ==================== STATIC METHOD: Manual Sync (CheckedOut/Cancelled/Rejected → available) ====================

ActionBookingSchema.statics.syncAccommodationToAvailable = async function () {
  try {
    const Accommodation = getAccommodationModel();
    if (!Accommodation) {
      return { success: false, message: "Accommodation model not found" };
    }

    const statusesToSync = ["CheckedOut", "Cancelled", "Rejected"];

    const bookings = await this.find({
      bookingItemModel: "Accommodation",
      status: { $in: statusesToSync },
    }).select("bookingItemId bookingNumber status");

    const accommodationIds = new Set();
    bookings.forEach((b) => {
      if (b.bookingItemId) {
        accommodationIds.add(b.bookingItemId.toString());
      }
    });

    if (accommodationIds.size === 0) {
      console.log("ℹ️ [syncAccommodationToAvailable] No bookings found to sync");
      return { success: true, updatedCount: 0 };
    }

    const result = await Accommodation.updateMany(
      {
        _id: { $in: Array.from(accommodationIds) },
        status: { $nin: ["available", "maintenance"] },
      },
      { $set: { status: "available" } }
    );

    console.log(
      `✅ [syncAccommodationToAvailable] Updated ${result.modifiedCount}/${accommodationIds.size} accommodation(s) to "available"`
    );

    return {
      success: true,
      updatedCount: result.modifiedCount,
      totalFound: accommodationIds.size,
    };
  } catch (error) {
    console.error("❌ [syncAccommodationToAvailable] Error:", error);
    throw error;
  }
};

// ==================== STATIC METHOD: Check if in Billing ====================

ActionBookingSchema.statics.isAccommodationInBilling = async function (accommodationId) {
  try {
    if (!accommodationId) {
      return { isInBilling: false, billingInfo: null };
    }

    const BillingHistory = getBillingHistoryModel();
    if (!BillingHistory) {
      return { isInBilling: false, billingInfo: null };
    }

    const result = await BillingHistory.findOne({
      "bookings.bookingItemId": accommodationId.toString(),
      "bookings.bookingItemModel": "Accommodation",
    }).select("_id transactionId status createdAt");

    return {
      isInBilling: !!result,
      billingInfo: result || null,
    };
  } catch (error) {
    console.error("❌ [isAccommodationInBilling] Error:", error);
    throw error;
  }
};

module.exports = mongoose.model("ActionBooking", ActionBookingSchema);