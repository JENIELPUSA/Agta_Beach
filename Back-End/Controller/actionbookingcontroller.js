const AsyncErrorHandler = require("../Utils/AsyncErrorHandler");
const Notification = require("../Models/NotificationSchema");
const UserLoginSchema = require("../Models/LogInDentalSchema");
const Order = require("../Models/OrderSchema");
const ActionBooking = require("../Models/ActionBooking");
const Customer = require("../Models/CustomerSchema");
const HistorySchema = require("../Models/BillingHistorySchema")
const mongoose = require("mongoose");

// =====================================
// HELPER: Get unit price based on booking item model
// =====================================
const getItemUnitPrice = async (bookingItemId, bookingItemModel) => {
  try {
    let item = null;

    switch (bookingItemModel) {
      case "Accommodation": {
        const Accommodation = mongoose.model("Accommodation");
        item = await Accommodation.findById(bookingItemId)
          .select("pricePerDay")
          .lean();
        return item?.pricePerDay || 0;
      }
      case "Rental": {
        const Rental = mongoose.model("Rental");
        item = await Rental.findById(bookingItemId).select("price").lean();
        return item?.price || 0;
      }
      case "Service": {
        const Service = mongoose.model("Service");
        item = await Service.findById(bookingItemId).select("price").lean();
        return item?.price || 0;
      }
      case "Activity": {
        const Activity = mongoose.model("Activity");
        item = await Activity.findById(bookingItemId).select("price").lean();
        return item?.price || 0;
      }
      default:
        return 0;
    }
  } catch (error) {
    console.error("❌ [getItemUnitPrice] Error:", error);
    return 0;
  }
};

// =====================================
// HELPER: Check if date is weekend
// =====================================
const isWeekendDate = (date) => {
  const d = new Date(date);
  const day = d.getDay(); // 0 = Sunday, 6 = Saturday
  return day === 0 || day === 6;
};

// =====================================
// HELPER: Compute total price
// =====================================
const computeTotalPrice = (unitPrice, expectedStay, bookingItemModel) => {
  const stay = parseInt(expectedStay) || 1;

  if (bookingItemModel === "Accommodation") {
    return unitPrice * stay;
  }

  // Para sa Service / Activity / Rental — adjust ayon sa business logic
  return unitPrice;
};

// =====================================
// ✅ HELPER: Parse & validate guest count (non-negative integer)
//    Returns: { provided, valid, value }
//    - provided: false kung undefined / null / ""
//    - valid: false kung hindi valid na non-negative integer
// =====================================
const parseCount = (raw) => {
  if (raw === undefined || raw === null || raw === "") {
    return { provided: false, valid: true, value: 0 };
  }

  const num = Number(raw);

  if (Number.isNaN(num) || num < 0 || !Number.isInteger(num)) {
    return { provided: true, valid: false, value: 0 };
  }

  return { provided: true, valid: true, value: num };
};

exports.getMyBilling = AsyncErrorHandler(async (req, res, next) => {
  const userId = req.user?._id;
  const role = req.user?.role;

  if (!userId) {
    return res.status(200).json({ success: true, data: [], summary: {} });
  }

  const userObj = new mongoose.Types.ObjectId(userId);
  const isAdmin = ["admin", "receptionist", "staff", "manager"].includes(role);
  const userFilter = isAdmin ? {} : { customerId: userObj };

  // =========================
  // AGGREGATE BOOKINGS - FULL PIPELINE
  // (kasama na ang possibleTotalAdult / possibleTotalChildren
  //  dahil buong document ang dala ng aggregate)
  // =========================
  const bookings = await ActionBooking.aggregate([
    // 1. Base match
    { $match: { status: "Confirmed", isDone: { $ne: true }, ...userFilter } },

    // 2. Exclude via billing history lookup
    {
      $lookup: {
        from: "billinghistories",
        localField: "bookingNumber",
        foreignField: "bookings.bookingNumber",
        as: "billingCheck",
      },
    },
    // ✅ EXCLUDE any na may existing billing history
    { $match: { billingCheck: { $size: 0 } } },

    // 3. Populate item details
    {
      $lookup: {
        from: "accommodations",
        localField: "bookingItemId",
        foreignField: "_id",
        as: "accommodationItem",
      },
    },
    {
      $lookup: {
        from: "rentals",
        localField: "bookingItemId",
        foreignField: "_id",
        as: "rentalItem",
      },
    },
    {
      $lookup: {
        from: "services",
        localField: "bookingItemId",
        foreignField: "_id",
        as: "serviceItem",
      },
    },
    {
      $lookup: {
        from: "activities",
        localField: "bookingItemId",
        foreignField: "_id",
        as: "activityItem",
      },
    },

    // 4. Populate customer
    {
      $lookup: {
        from: "userloginschemas",
        localField: "customerId",
        foreignField: "_id",
        as: "customerArray",
      },
    },
    {
      $addFields: {
        customer: {
          $cond: {
            if: { $gt: [{ $size: "$customerArray" }, 0] },
            then: { $arrayElemAt: ["$customerArray", 0] },
            else: { name: "Guest User", email: "guest@example.com" },
          },
        },
      },
    },
    { $project: { customerArray: 0 } },

    // 5. Populate approver
    {
      $lookup: {
        from: "userloginschemas",
        localField: "approverId",
        foreignField: "_id",
        as: "approverArray",
      },
    },
    {
      $addFields: {
        approver: {
          $cond: {
            if: { $gt: [{ $size: "$approverArray" }, 0] },
            then: { $arrayElemAt: ["$approverArray", 0] },
            else: { name: "N/A", email: "N/A" },
          },
        },
      },
    },
    { $project: { approverArray: 0 } },

    // 6. Compute item details
    {
      $addFields: {
        itemDetails: {
          $switch: {
            branches: [
              {
                case: { $eq: ["$bookingItemModel", "Accommodation"] }, then: {
                  $arrayElemAt: ["$accommodationItem", 0]
                }
              },
              { case: { $eq: ["$bookingItemModel", "Rental"] }, then: { $arrayElemAt: ["$rentalItem", 0] } },
              { case: { $eq: ["$bookingItemModel", "Service"] }, then: { $arrayElemAt: ["$serviceItem", 0] } },
              { case: { $eq: ["$bookingItemModel", "Activity"] }, then: { $arrayElemAt: ["$activityItem", 0] } },
            ],
            default: null,
          },
        },
        itemName: {
          $switch: {
            branches: [
              {
                case: { $eq: ["$bookingItemModel", "Accommodation"] }, then: {
                  $cond: [{
                    $gt: [{
                      $size:
                        "$accommodationItem"
                    }, 0]
                  }, { $arrayElemAt: ["$accommodationItem.name", 0] }, "Unknown"]
                }
              },
              {
                case: { $eq: ["$bookingItemModel", "Rental"] }, then: {
                  $cond: [{
                    $gt: [{ $size: "$rentalItem" }, 0]
                  }, { $arrayElemAt: ["$rentalItem.name", 0] }, "Unknown"]
                }
              },
              {
                case: { $eq: ["$bookingItemModel", "Service"] }, then: {
                  $cond: [{
                    $gt: [{ $size: "$serviceItem" }, 0]
                  }, { $arrayElemAt: ["$serviceItem.name", 0] }, "Unknown"]
                }
              },
              {
                case: { $eq: ["$bookingItemModel", "Activity"] }, then: {
                  $cond: [{
                    $gt: [{ $size: "$activityItem" },
                      0]
                  }, { $arrayElemAt: ["$activityItem.name", 0] }, "Unknown"]
                }
              },
            ],
            default: "Unknown",
          },
        },
        itemImage: {
          $switch: {
            branches: [
              {
                case: { $eq: ["$bookingItemModel", "Accommodation"] }, then: {
                  $cond: [{
                    $gt: [{
                      $size:
                        "$accommodationItem"
                    }, 0]
                  }, { $arrayElemAt: ["$accommodationItem.avatar.url", 0] }, null]
                }
              },
              {
                case: { $eq: ["$bookingItemModel", "Rental"] }, then: {
                  $cond: [{
                    $gt: [{ $size: "$rentalItem" }, 0]
                  }, { $arrayElemAt: ["$rentalItem.avatar.url", 0] }, null]
                }
              },
              {
                case: { $eq: ["$bookingItemModel", "Service"] }, then: {
                  $cond: [{
                    $gt: [{ $size: "$serviceItem" }, 0]
                  }, { $arrayElemAt: ["$serviceItem.avatar.url", 0] }, null]
                }
              },
              {
                case: { $eq: ["$bookingItemModel", "Activity"] }, then: {
                  $cond: [{
                    $gt: [{ $size: "$activityItem" },
                      0]
                  }, { $arrayElemAt: ["$activityItem.avatar.url", 0] }, null]
                }
              },
            ],
            default: null,
          },
        },
        customerName: "$customer.name",
        customerEmail: "$customer.email",
        approverName: "$approver.name",
        status: "$status",
        createdAt: "$created_at",
        type: { $literal: "Booking" },
        bookingNumber: "$bookingNumber",
        isCompleted: "$isDone",
        displayAmount: "$totalPrice",
        originalAmount: "$totalPrice",
      },
    },
  ]);

  // =========================
  // AGGREGATE ORDERS - FULL PIPELINE
  // =========================
  const orders = await Order.aggregate([
    // 1. Base match
    { $match: { status: "completed", "payment.status": { $ne: "paid" }, isDone: { $ne: true }, ...userFilter } },

    // 2. Exclude via billing history lookup
    {
      $lookup: {
        from: "billinghistories",
        localField: "orderId",
        foreignField: "bookings.orderId",
        as: "billingCheck",
      },
    },
    // ✅ EXCLUDE any na may existing billing history
    { $match: { billingCheck: { $size: 0 } } },

    // 3. Populate customer/user
    {
      $lookup: {
        from: "userloginschemas",
        localField: "userId",
        foreignField: "_id",
        as: "userArray",
      },
    },
    {
      $addFields: {
        user: {
          $cond: {
            if: { $gt: [{ $size: "$userArray" }, 0] },
            then: { $arrayElemAt: ["$userArray", 0] },
            else: { name: "Guest User", email: "guest@example.com" },
          },
        },
      },
    },
    { $project: { userArray: 0 } },

    // 4. Computed fields
    {
      $addFields: {
        customerName: { $ifNull: ["$customerName", "$user.name"] },
        customerEmail: "$user.email",
        orderNumber: "$orderId",
        status: "$status",
        orderStatus: "$status",
        createdAt: "$orderDate",
        type: { $literal: "Order" },
        displayAmount: "$totals.totalAmount",
        originalAmount: "$totals.totalAmount",
        isCompleted: "$isDone",
      },
    },
  ]);

  // =========================
  // RESPONSE
  // =========================
  const data = [...bookings, ...orders].sort((a, b) =>
    new Date(b.createdAt) - new Date(a.createdAt)
  );



  res.status(200).json({
    success: true,
    data,
    totalItems: data.length,
    summary: {
      bookingTotal: bookings.reduce((s, b) => s + Number(b.displayAmount || 0), 0),
      orderTotal: orders.reduce((s, o) => s + Number(o.displayAmount || 0), 0),
      totalBookings: bookings.length,
      totalOrders: orders.length,
    },
  });
});


exports.getAllBookings = AsyncErrorHandler(async (req, res) => {
  try {
    const { dateFrom, dateTo, page = 1, limit = 10, search } = req.query;

    const role = req.user?.role;

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const pageSize = parseInt(limit);

    // =========================
    // 1. DYNAMIC FILTER OBJECT
    // =========================
    let filter = {};

    if (dateFrom || dateTo) {
      filter.created_at = {};

      if (dateFrom) {
        filter.created_at.$gte = new Date(dateFrom);
      }

      if (dateTo) {
        const endOfDay = new Date(dateTo);
        endOfDay.setHours(23, 59, 59, 999);
        filter.created_at.$lte = endOfDay;
      }
    }

    // SEARCH FILTER
    if (search && search.trim() !== "") {
      filter.$or = [
        { bookingNumber: { $regex: search, $options: "i" } },
        { status: { $regex: search, $options: "i" } },
        { bookingItemModel: { $regex: search, $options: "i" } },
      ];
    }

    // =========================
    // 2. AGGREGATION
    // =========================
    const results = await ActionBooking.aggregate([
      { $match: filter },
      { $sort: { created_at: -1 } },

      // CUSTOMER USER
      {
        $lookup: {
          from: "userloginschemas",
          localField: "customerId",
          foreignField: "_id",
          as: "customerUser",
        },
      },
      {
        $unwind: {
          path: "$customerUser",
          preserveNullAndEmptyArrays: true,
        },
      },

      {
        $lookup: {
          from: "customers",
          localField: "customerUser.linkedId",
          foreignField: "_id",
          as: "customer",
        },
      },
      {
        $unwind: {
          path: "$customer",
          preserveNullAndEmptyArrays: true,
        },
      },

      // ACCOMMODATION
      {
        $lookup: {
          from: "accommodations",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Accommodation"] },
                  ],
                },
              },
            },
          ],
          as: "accommodation",
        },
      },

      // SERVICE
      {
        $lookup: {
          from: "services",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Service"] },
                  ],
                },
              },
            },
          ],
          as: "service",
        },
      },

      // ACTIVITY
      {
        $lookup: {
          from: "activities",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Activity"] },
                  ],
                },
              },
            },
          ],
          as: "activity",
        },
      },

      // RENTAL
      {
        $lookup: {
          from: "rentals",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Rental"] },
                  ],
                },
              },
            },
          ],
          as: "rental",
        },
      },

      // MERGE BOOKING ITEM
      {
        $addFields: {
          bookingItem: {
            $switch: {
              branches: [
                {
                  case: {
                    $eq: ["$bookingItemModel", "Accommodation"],
                  },
                  then: {
                    $arrayElemAt: ["$accommodation", 0],
                  },
                },
                {
                  case: {
                    $eq: ["$bookingItemModel", "Service"],
                  },
                  then: {
                    $arrayElemAt: ["$service", 0],
                  },
                },
                {
                  case: {
                    $eq: ["$bookingItemModel", "Activity"],
                  },
                  then: {
                    $arrayElemAt: ["$activity", 0],
                  },
                },
                {
                  case: {
                    $eq: ["$bookingItemModel", "Rental"],
                  },
                  then: {
                    $arrayElemAt: ["$rental", 0],
                  },
                },
              ],
              default: null,
            },
          },
        },
      },

      // =========================
      // 3. LOOKUP BILLING HISTORY
      // =========================
      {
        $lookup: {
          from: "billinghistories",
          let: {
            bookingRef: "$bookingNumber",
            bookingId: "$_id",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $or: [
                    {
                      $eq: ["$bookings.bookingNumber", "$$bookingRef"],
                    },
                    {
                      $eq: ["$bookings._id", "$$bookingId"],
                    },
                    {
                      $in: ["$$bookingRef", "$bookings.bookingNumber"],
                    },
                  ],
                },
              },
            },
            {
              $addFields: {
                matchingBooking: {
                  $arrayElemAt: [
                    {
                      $filter: {
                        input: "$bookings",
                        as: "b",
                        cond: {
                          $or: [
                            {
                              $eq: ["$$b.bookingNumber", "$$bookingRef"],
                            },
                            {
                              $eq: ["$$b._id", "$$bookingId"],
                            },
                          ],
                        },
                      },
                    },
                    0,
                  ],
                },
              },
            },
            {
              $match: {
                matchingBooking: { $ne: null },
              },
            },
            {
              $sort: {
                createdAt: -1,
              },
            },
            {
              $project: {
                _id: 0,
                transactionId: 1,
                status: 1,
                paymentDetails: 1,
                "matchingBooking.paymentStatus": 1,
                "matchingBooking.paymentAmount": 1,
                "matchingBooking.remainingBalance": 1,
                createdAt: 1,
                updatedAt: 1,
              },
            },
          ],
          as: "billingHistory",
        },
      },

      // =========================
      // 4. PROCESS BILLING DATA
      // =========================
      {
        $addFields: {
          latestBilling: {
            $arrayElemAt: ["$billingHistory", 0],
          },

          allBilling: "$billingHistory",

          hasBilling: {
            $gt: [{ $size: "$billingHistory" }, 0],
          },

          paymentStatus: {
            $cond: {
              if: {
                $gt: [{ $size: "$billingHistory" }, 0],
              },
              then: {
                $switch: {
                  branches: [
                    {
                      case: {
                        $eq: ["$latestBilling.status", "fully_paid"],
                      },
                      then: "fully_paid",
                    },
                    {
                      case: {
                        $eq: ["$latestBilling.status", "partial"],
                      },
                      then: "partial",
                    },
                    {
                      case: {
                        $and: [
                          {
                            $eq: [
                              "$latestBilling.paymentDetails.paymentType",
                              "full",
                            ],
                          },
                          {
                            $eq: ["$latestBilling.status", "completed"],
                          },
                        ],
                      },
                      then: "fully_paid",
                    },
                  ],
                  default: "unpaid",
                },
              },
              else: "unpaid",
            },
          },

          totalPaidAmount: {
            $cond: {
              if: {
                $gt: [{ $size: "$billingHistory" }, 0],
              },
              then: {
                $sum: "$billingHistory.paymentDetails.paymentAmount",
              },
              else: 0,
            },
          },

          bookingPaymentAmount: {
            $cond: {
              if: {
                $gt: [{ $size: "$billingHistory" }, 0],
              },
              then: "$latestBilling.matchingBooking.paymentAmount",
              else: 0,
            },
          },

          remainingBalance: {
            $cond: {
              if: {
                $gt: [{ $size: "$billingHistory" }, 0],
              },
              then: {
                $cond: {
                  if: {
                    $eq: ["$latestBilling.status", "partial"],
                  },
                  then: "$latestBilling.matchingBooking.remainingBalance",
                  else: 0,
                },
              },
              else: null,
            },
          },

          isFullyPaid: {
            $cond: {
              if: {
                $gt: [{ $size: "$billingHistory" }, 0],
              },
              then: {
                $or: [
                  {
                    $eq: ["$latestBilling.status", "fully_paid"],
                  },
                  {
                    $eq: ["$latestBilling.status", "completed"],
                  },
                  {
                    $eq: [
                      "$latestBilling.paymentDetails.paymentType",
                      "full",
                    ],
                  },
                ],
              },
              else: false,
            },
          },

          isPayment: {
            $gt: [
              {
                $size: {
                  $filter: {
                    input: "$billingHistory",
                    as: "b",
                    cond: {
                      $or: [
                        {
                          $eq: ["$$b.status", "fully_paid"],
                        },
                        {
                          $eq: ["$$b.status", "completed"],
                        },
                        {
                          $and: [
                            {
                              $eq: [
                                "$$b.paymentDetails.paymentType",
                                "full",
                              ],
                            },
                            {
                              $eq: ["$$b.status", "completed"],
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
              0,
            ],
          },
        },
      },

      // =========================
      // 5. CALCULATE ADJUSTED AMOUNT
      // =========================
      {
        $addFields: {
          originalAmount: {
            $cond: {
              if: {
                $gt: ["$totalPrice", 0],
              },
              then: "$totalPrice",
              else: "$amount",
            },
          },

          adjustedAmount: {
            $cond: {
              if: {
                $and: [
                  {
                    $eq: ["$paymentStatus", "partial"],
                  },
                  {
                    $gt: ["$bookingPaymentAmount", 0],
                  },
                ],
              },
              then: {
                $subtract: [
                  {
                    $cond: {
                      if: {
                        $gt: ["$totalPrice", 0],
                      },
                      then: "$totalPrice",
                      else: "$amount",
                    },
                  },
                  "$bookingPaymentAmount",
                ],
              },
              else: {
                $cond: {
                  if: {
                    $gt: ["$totalPrice", 0],
                  },
                  then: "$totalPrice",
                  else: "$amount",
                },
              },
            },
          },

          displayAmount: {
            $switch: {
              branches: [
                {
                  case: {
                    $eq: ["$paymentStatus", "fully_paid"],
                  },
                  then: 0,
                },
                {
                  case: {
                    $eq: ["$paymentStatus", "partial"],
                  },
                  then: {
                    $subtract: [
                      {
                        $cond: {
                          if: {
                            $gt: ["$totalPrice", 0],
                          },
                          then: "$totalPrice",
                          else: "$amount",
                        },
                      },
                      "$bookingPaymentAmount",
                    ],
                  },
                },
              ],
              default: {
                $cond: {
                  if: {
                    $gt: ["$totalPrice", 0],
                  },
                  then: "$totalPrice",
                  else: "$amount",
                },
              },
            },
          },

          paymentStatusText: {
            $switch: {
              branches: [
                {
                  case: {
                    $eq: ["$paymentStatus", "fully_paid"],
                  },
                  then: "Fully Paid",
                },
                {
                  case: {
                    $eq: ["$paymentStatus", "partial"],
                  },
                  then: "Partially Paid",
                },
              ],
              default: "Unpaid",
            },
          },

          paymentCount: {
            $size: "$billingHistory",
          },
        },
      },

      // =========================
      // 6. CLEANUP (EXCLUSION ONLY)
      // =========================
      {
        $project: {
          accommodation: 0,
          service: 0,
          activity: 0,
          rental: 0,
          customerUser: 0,
          billingHistory: 0,
          latestBilling: 0,
        },
      },

      // =========================
      // 7. PAGINATION (FACET)
      // =========================
      {
        $facet: {
          metadata: [
            {
              $count: "total",
            },
          ],
          data: [
            {
              $skip: skip,
            },
            {
              $limit: pageSize,
            },
          ],
        },
      },
    ]);

    const totalCount = results[0].metadata[0]?.total || 0;
    const bookings = results[0].data;
    const totalPages = Math.ceil(totalCount / pageSize);

    return res.status(200).json({
      success: true,
      totalCount,
      totalPages,
      currentPage: parseInt(page),
      limit: pageSize,
      data: bookings,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to fetch bookings",
      error: error.message,
      errorName: error.name,
      errorCode: error.code,
      ...(process.env.NODE_ENV === "development" && {
        stack: error.stack,
      }),
    });
  }
});


exports.createBooking = AsyncErrorHandler(async (req, res) => {
  try {
    const {
      bookingItemId,
      bookingItemModel,
      first_name,
      last_name,
      middle_name,
      suffix,
      email,
      password,
      expected_stay,
      checkIn,
      checkOut,
      userId,
      possibleTotalAdult,
      possibleTotalChildren,
    } = req.body;

    const role = req.user.role;


    console.log("req.body", req.body)

    // =====================================
    // ✅ 0. VALIDATE POSSIBLE GUEST COUNTS
    // =====================================
    const parsedPossibleAdult = parseCount(possibleTotalAdult);
    if (!parsedPossibleAdult.valid) {
      return res.status(400).json({
        success: false,
        message: "possibleTotalAdult must be a valid non-negative whole number",
      });
    }

    const parsedPossibleChildren = parseCount(possibleTotalChildren);
    if (!parsedPossibleChildren.valid) {
      return res.status(400).json({
        success: false,
        message:
          "possibleTotalChildren must be a valid non-negative whole number",
      });
    }

    const finalPossibleTotalAdult = parsedPossibleAdult.value;
    const finalPossibleTotalChildren = parsedPossibleChildren.value;

    console.log(
      `👥 Possible guests — Adult: ${finalPossibleTotalAdult}, Children: ${finalPossibleTotalChildren}`
    );

    let guestUserId = null;
    let customerId = null;
    let isWalkin = false;
    let shouldCreateUser = true;

    // =====================================
    // 1. RECEPTIONIST / ADMIN — WALK-IN
    // =====================================
    if (role === "receptionist" || role === "admin") {
      isWalkin = true;

      if (bookingItemModel === "Rental" || bookingItemModel === "Service") {
        shouldCreateUser = false;
        console.log(
          `ℹ️ ${bookingItemModel} booking - will create customer only, no user account`
        );
      }

      // =====================================
      // 1A. EXISTING USER (may userId)
      // =====================================
      if (userId) {
        const existingUser = await UserLoginSchema.findById(userId);

        if (existingUser) {
          console.log(
            `👤 Using existing user account: ${existingUser.username}`
          );
          guestUserId = existingUser._id;
          customerId = existingUser.linkedId;

          if (first_name || last_name || middle_name || suffix) {
            await Customer.findByIdAndUpdate(customerId, {
              first_name: first_name || existingUser.customer?.first_name,
              last_name: last_name || existingUser.customer?.last_name,
              middle_name: middle_name || existingUser.customer?.middle_name,
              suffix: suffix || existingUser.customer?.suffix,
            });
          }
        } else {
          return res.status(404).json({
            success: false,
            message: "User not found with the provided userId",
          });
        }
      }

      // =====================================
      // 1B. NEW WALK-IN (walang userId)
      // =====================================
      else {
        const customer = await Customer.create({
          first_name: first_name || "Walk-in",
          last_name: last_name || "Guest",
          middle_name: middle_name || "",
          suffix: suffix || "",
          ...(email && email.trim() ? { email: email.toLowerCase().trim() } : {}),
          avatar: {
            url: "",
            public_id: "",
          },
        });

        customerId = customer._id;
        console.log(
          `✅ Created walk-in customer: ${first_name || "Walk-in"} ${last_name || "Guest"} (${customerId})`
        );

        if (shouldCreateUser) {
          const existingUser = await UserLoginSchema.findOne({
            linkedId: customerId,
          });

          if (!existingUser) {
            const placeholderEmail =
              email && email.trim()
                ? email.toLowerCase().trim()
                : `walkin_${Date.now()}@walkin.local`;

            const placeholderPassword =
              password && password.length >= 6
                ? password
                : `walkin_${Date.now()}_temp`;

            console.log("🔐 Creating walk-in UserLoginSchema with:", {
              email: placeholderEmail,
              username: placeholderEmail,
              role: "customer",
              linkedId: customerId,
              passwordLength: placeholderPassword.length,
            });

            const newUser = await UserLoginSchema.create({
              first_name: first_name || "Walk-in",
              last_name: last_name || "Guest",
              middle_name: middle_name || "",
              suffix: suffix || "",
              email: placeholderEmail,
              password: placeholderPassword,
              confirmPassword: placeholderPassword,
              username: placeholderEmail,
              role: "customer",
              linkedId: customerId,
              isVerified: false,
            });

            guestUserId = newUser._id;

            const verifyUser = await UserLoginSchema.findById(newUser._id)
              .select("+password")
              .lean();

          } else {
            guestUserId = existingUser._id;
          }
        } else {
          const placeholderEmail =
            email && email.trim()
              ? email.toLowerCase().trim()
              : `walkin_temp_${Date.now()}@walkin.local`;

          const placeholderPassword =
            password && password.length >= 6
              ? password
              : `walkin_temp_${Date.now()}`;

          const tempUser = await UserLoginSchema.create({
            first_name: first_name || "Walk-in",
            last_name: last_name || "Guest",
            email: placeholderEmail,
            username: `walkin_temp_${Date.now()}`,
            password: placeholderPassword,
            confirmPassword: placeholderPassword,
            role: "customer",
            linkedId: customerId,
            isVerified: false,
          });

          guestUserId = tempUser._id;
          console.log(
            `✅ Created temporary user account for ${bookingItemModel} booking (${tempUser._id})`
          );
        }
      }
    }

    // =====================================
    // 2. NON-RECEPTIONIST (regular user)
    // =====================================
    else {
      const targetUserId = req.body.userId || req.body.customerId || req.user?._id;
      isWalkin = false;

      const user = await UserLoginSchema.findById(targetUserId);
      if (!user) {
        return res.status(404).json({
          success: false,
          message: "User not found",
        });
      }

      const linkedCustomerId = user.linkedId || req.user?.linkId;
      const customer = linkedCustomerId
        ? await Customer.findById(linkedCustomerId).lean()
        : null;

      const frontIdUrl =
        customer?.imageId?.front?.url ||
        (typeof customer?.imageId?.front === "string"
          ? customer.imageId.front
          : "");
      const backIdUrl =
        customer?.imageId?.back?.url ||
        (typeof customer?.imageId?.back === "string"
          ? customer.imageId.back
          : "");

      if (!customer || !frontIdUrl.trim() || !backIdUrl.trim()) {
        return res.status(403).json({
          success: false,
          code: "MISSING_VALID_ID",
          message:
            "Please upload both the front and back of your valid ID before creating a booking.",
        });
      }

      customerId = linkedCustomerId;
      guestUserId = user._id;
    }

    // =====================================
    // 3. DETERMINE BOOKING STATUS
    // =====================================
    const bookingStatus = "Pending";
    console.log(
      `📌 Booking status set to: ${bookingStatus} (isWalkin: ${isWalkin})`
    );

    // =====================================
    // 4. COMPUTE CHECK-IN / CHECK-OUT
    // =====================================
    const finalCheckIn = checkIn ? new Date(checkIn) : new Date();

    let finalCheckOut = checkOut ? new Date(checkOut) : null;
    if (!finalCheckOut && finalCheckIn && expected_stay) {
      finalCheckOut = new Date(finalCheckIn);
      finalCheckOut.setDate(
        finalCheckOut.getDate() + parseInt(expected_stay)
      );
    }

    console.log("📍 Final checkIn:", finalCheckIn);
    console.log("📍 Final checkOut:", finalCheckOut);

    // =====================================
    // 4.5 COMPUTE UNIT PRICE / WEEKEND / TOTAL
    // =====================================
    const unitPrice = await getItemUnitPrice(
      bookingItemId,
      bookingItemModel
    );
    const isWeekend = isWeekendDate(finalCheckIn);
    const totalPrice = computeTotalPrice(
      unitPrice,
      expected_stay,
      bookingItemModel
    );

    console.log("💰 unitPrice:", unitPrice);
    console.log("💰 isWeekend:", isWeekend);
    console.log("💰 totalPrice:", totalPrice);

    // =====================================
    // 5. CREATE BOOKING
    // =====================================
    const booking = await ActionBooking.create({
      customerId: guestUserId,
      bookingItemId,
      bookingItemModel,
      isWalkin: isWalkin,
      expected_stay: expected_stay || 1,
      checkIn: finalCheckIn,
      checkOut: finalCheckOut,
      status: bookingStatus,

      unitPrice: req.body.unitPrice,
      isWeekend: req.body.isWeekend,
      totalPrice: req.body.totalPrice,
      weekdaysPrice: req.body.weekdaysPrice,
      weekendPrice: req.body.weekendPrice,
      weekdaysBreakfastPrice: req.body.weekdaysBreakfastPrice,
      weekendBreakfastPrice: req.body.weekendBreakfastPrice,

      // ✅ BAGO: Possible (expected) guests — nilalagay na agad sa pag-book
      possibleTotalAdult: finalPossibleTotalAdult,
      possibleTotalChildren: finalPossibleTotalChildren,
    });

    // =====================================
    // 6. AGGREGATION (FULL DETAILS)
    // =====================================
    const detailedBookingArray = await ActionBooking.aggregate([
      { $match: { _id: booking._id } },
      {
        $lookup: {
          from: "userloginschemas",
          localField: "customerId",
          foreignField: "_id",
          as: "customerUser",
        },
      },
      { $unwind: { path: "$customerUser", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "customers",
          localField: "customerUser.linkedId",
          foreignField: "_id",
          as: "customer",
        },
      },
      { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },

      // ACCOMMODATION
      {
        $lookup: {
          from: "accommodations",
          let: { id: "$bookingItemId", model: "$bookingItemModel" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Accommodation"] },
                  ],
                },
              },
            },
          ],
          as: "accommodation",
        },
      },
      // SERVICE
      {
        $lookup: {
          from: "services",
          let: { id: "$bookingItemId", model: "$bookingItemModel" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Service"] },
                  ],
                },
              },
            },
          ],
          as: "service",
        },
      },
      // ACTIVITY
      {
        $lookup: {
          from: "activities",
          let: { id: "$bookingItemId", model: "$bookingItemModel" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Activity"] },
                  ],
                },
              },
            },
          ],
          as: "activity",
        },
      },
      // RENTAL
      {
        $lookup: {
          from: "rentals",
          let: { id: "$bookingItemId", model: "$bookingItemModel" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Rental"] },
                  ],
                },
              },
            },
          ],
          as: "rental",
        },
      },
      // MERGE FINAL ITEM
      {
        $addFields: {
          bookingItem: {
            $switch: {
              branches: [
                {
                  case: { $eq: ["$bookingItemModel", "Accommodation"] },
                  then: { $arrayElemAt: ["$accommodation", 0] },
                },
                {
                  case: { $eq: ["$bookingItemModel", "Service"] },
                  then: { $arrayElemAt: ["$service", 0] },
                },
                {
                  case: { $eq: ["$bookingItemModel", "Activity"] },
                  then: { $arrayElemAt: ["$activity", 0] },
                },
                {
                  case: { $eq: ["$bookingItemModel", "Rental"] },
                  then: { $arrayElemAt: ["$rental", 0] },
                },
              ],
              default: null,
            },
          },
        },
      },
      {
        $project: {
          accommodation: 0,
          service: 0,
          activity: 0,
          rental: 0,
          customerUser: 0,
        },
      },
    ]);

    const finalBookingData = detailedBookingArray[0];

    // =====================================
    // 7. SOCKET EMIT (BOOKING)
    // =====================================
    const io = req.app.get("socketio");

    if (io) {
      const payload = {
        booking: finalBookingData,
        message: `New ${isWalkin ? "walk-in " : ""}booking created (${bookingStatus})`,
      };

      io.to("admin").emit("newBooking", payload);
      io.to("receptionist").emit("newBooking", payload);

      console.log(
        `📡 BOOKING EMITTED TO ADMIN + RECEPTIONIST (Status: ${bookingStatus})`
      );
    }

    const staffMembers = await UserLoginSchema.find({
      role: { $in: ["admin", "receptionist"] },
    }).select("_id");

    // =====================================
    // 8. CREATE NOTIFICATION
    // =====================================
    const viewersList = staffMembers.map((staff) => ({
      user: staff._id,
      isRead: false,
    }));

    const newNotification = await Notification.create({
      message: `New ${isWalkin ? "walk-in " : ""}booking created for ${bookingItemModel} (${bookingStatus}) - ${expected_stay || 1} day${expected_stay > 1 ? "s" : ""}`,
      FileId: finalBookingData?._id,
      viewers: viewersList,
    });

    // =====================================
    // 9. SOCKET EMIT (NOTIFICATION)
    // =====================================
    if (io) {
      const notifPayload = {
        _id: newNotification._id,
        message: newNotification.message,
        FileId: newNotification.FileId,
        viewers: newNotification.viewers,
        createdAt: newNotification.createdAt,
      };

      io.to("admin").emit("newNotification", notifPayload);
      io.to("receptionist").emit("newNotification", notifPayload);
      io.to("receptionist").emit("createBooking", notifPayload);
    }

    // =====================================
    // 10. RESPONSE
    // =====================================
    const responseData = {
      success: true,
      message: "Booking created successfully",
      data: finalBookingData,
      status: bookingStatus,
    };

    if (role === "receptionist" || role === "admin") {
      if (userId) {
        responseData.userInfo = {
          userId: userId,
          message: "Used existing user account",
          isExistingUser: true,
        };
      } else {
        responseData.customerInfo = {
          customerId: customerId,
          name: `${first_name || "Walk-in"} ${last_name || "Guest"}`,
          email: email || null,
          bookingType: bookingItemModel,
          hasUserAccount: shouldCreateUser,
          username: null,
          isWalkin: true,
          expected_stay: expected_stay || 1,
          checkIn: finalCheckIn,
          checkOut: finalCheckOut,
          status: bookingStatus,
          unitPrice: req.body.unitPrice,
          isWeekend: req.body.isWeekend,
          totalPrice: req.body.totalPrice,

          // ✅ BAGO
          possibleTotalAdult: finalPossibleTotalAdult,
          possibleTotalChildren: finalPossibleTotalChildren,

          message: shouldCreateUser
            ? "Walk-in customer and temporary account created"
            : "Walk-in customer created (no user account for rentals/services)",
        };
      }
    }

    res.status(201).json(responseData);
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to create booking",
      error: error.message,
    });
  }
});


exports.getSingleBooking = AsyncErrorHandler(async (req, res) => {
  const booking = await ActionBooking.findById(req.params.id)
    .populate("customerId")
    .populate("approverId");

  if (!booking) {
    return res.status(404).json({
      success: false,
      message: "Booking not found",
    });
  }

  res.status(200).json({
    success: true,
    data: booking,
  });
});



exports.updateBookingStatus = AsyncErrorHandler(async (req, res) => {
  try {
    const {
      status,
      approverId,
      checkIn,
      checkOut,
      totalAdult,
      totalChild,
      possibleTotalAdult,
      possibleTotalChildren,
      expected_stay,
      actualNumberGuest,
    } = req.body;

    let booking = await ActionBooking.findById(req.params.id);

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found",
      });
    }

    // =========================
    // BUILD UPDATE OBJECT
    // IGNORE EMPTY VALUES
    // =========================
    const updateData = Object.fromEntries(
      Object.entries({
        status,
        approverId,
        checkIn,
        checkOut,
        totalAdult,
        totalChild,
        possibleTotalAdult,
        possibleTotalChildren,
        expected_stay,
        actualNumberGuest,
      }).filter(
        ([_, value]) =>
          value !== undefined &&
          value !== null &&
          value !== ""
      )
    );

    // =========================
    // VALIDATE TOTAL ADULT
    // =========================
    if (updateData.totalAdult !== undefined) {
      updateData.totalAdult = Number(updateData.totalAdult);

      if (
        Number.isNaN(updateData.totalAdult) ||
        updateData.totalAdult < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "totalAdult must be a valid non-negative number",
        });
      }
    }

    // =========================
    // VALIDATE TOTAL CHILD
    // =========================
    if (updateData.totalChild !== undefined) {
      updateData.totalChild = Number(updateData.totalChild);

      if (
        Number.isNaN(updateData.totalChild) ||
        updateData.totalChild < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "totalChild must be a valid non-negative number",
        });
      }
    }

    // =========================
    // ✅ VALIDATE POSSIBLE TOTAL ADULT
    // =========================
    if (updateData.possibleTotalAdult !== undefined) {
      const parsed = parseCount(updateData.possibleTotalAdult);

      if (!parsed.valid) {
        return res.status(400).json({
          success: false,
          message:
            "possibleTotalAdult must be a valid non-negative whole number",
        });
      }

      updateData.possibleTotalAdult = parsed.value;
    }

    // =========================
    // ✅ VALIDATE POSSIBLE TOTAL CHILDREN
    // =========================
    if (updateData.possibleTotalChildren !== undefined) {
      const parsed = parseCount(updateData.possibleTotalChildren);

      if (!parsed.valid) {
        return res.status(400).json({
          success: false,
          message:
            "possibleTotalChildren must be a valid non-negative whole number",
        });
      }

      updateData.possibleTotalChildren = parsed.value;
    }

    // =========================
    // AUTO COMPUTE TOTAL GUEST
    // totalAdult + totalChild
    // (possible values are NOT included)
    // =========================
    if (
      updateData.totalAdult !== undefined ||
      updateData.totalChild !== undefined
    ) {
      const finalAdult =
        updateData.totalAdult !== undefined
          ? updateData.totalAdult
          : booking.totalAdult || 0;

      const finalChild =
        updateData.totalChild !== undefined
          ? updateData.totalChild
          : booking.totalChild || 0;

      updateData.actualNumberGuest = finalAdult + finalChild;
    }

    // =========================
    // VALIDATE ACTUAL NUMBER GUEST
    // =========================
    if (updateData.actualNumberGuest !== undefined) {
      updateData.actualNumberGuest = Number(
        updateData.actualNumberGuest
      );

      if (
        Number.isNaN(updateData.actualNumberGuest) ||
        updateData.actualNumberGuest < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "actualNumberGuest must be a valid non-negative number",
        });
      }
    }

    // =========================
    // REQUIRE GUEST COUNT WHEN CHECK-IN
    // =========================
    if (updateData.status === "CheckIn") {
      if (
        updateData.actualNumberGuest === undefined ||
        updateData.actualNumberGuest < 1
      ) {
        return res.status(400).json({
          success: false,
          message: "At least one guest is required when status is CheckIn",
        });
      }
    }

    // =========================
    // AUTO COMPUTE CHECKOUT
    // =========================
    if (
      updateData.checkIn &&
      updateData.expected_stay &&
      !updateData.checkOut
    ) {
      const checkInDate = new Date(updateData.checkIn);

      checkInDate.setDate(
        checkInDate.getDate() +
        parseInt(updateData.expected_stay)
      );

      updateData.checkOut = checkInDate;
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid fields to update",
      });
    }

    // =========================
    // RECOMPUTE PRICE
    // =========================
    if (
      updateData.expected_stay !== undefined ||
      updateData.checkIn !== undefined
    ) {
      const newCheckIn =
        updateData.checkIn || booking.checkIn;

      const newExpectedStay =
        updateData.expected_stay !== undefined
          ? updateData.expected_stay
          : booking.expected_stay;

      const unitPrice = await getItemUnitPrice(
        booking.bookingItemId,
        booking.bookingItemModel
      );

      const isWeekend = isWeekendDate(newCheckIn);

      const totalPrice = computeTotalPrice(
        unitPrice,
        newExpectedStay,
        booking.bookingItemModel
      );

      updateData.unitPrice = unitPrice;
      updateData.isWeekend = isWeekend;
      updateData.totalPrice = totalPrice;
    }

    // =========================
    // APPLY UPDATE TO DOCUMENT
    // =========================
    Object.assign(booking, updateData);

    await booking.save();

    // =========================
    // ENRICHED BOOKING (LOOKUP)
    // =========================
    const detailedBookingArray = await ActionBooking.aggregate([
      {
        $match: {
          _id: booking._id,
        },
      },

      // CUSTOMER USER
      {
        $lookup: {
          from: "userloginschemas",
          localField: "customerId",
          foreignField: "_id",
          as: "customerUser",
        },
      },
      {
        $unwind: {
          path: "$customerUser",
          preserveNullAndEmptyArrays: true,
        },
      },

      // CUSTOMER
      {
        $lookup: {
          from: "customers",
          localField: "customerUser.linkedId",
          foreignField: "_id",
          as: "customer",
        },
      },
      {
        $unwind: {
          path: "$customer",
          preserveNullAndEmptyArrays: true,
        },
      },

      // ACCOMMODATION
      {
        $lookup: {
          from: "accommodations",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Accommodation"] },
                  ],
                },
              },
            },
          ],
          as: "accommodation",
        },
      },

      // SERVICE
      {
        $lookup: {
          from: "services",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Service"] },
                  ],
                },
              },
            },
          ],
          as: "service",
        },
      },

      // ACTIVITY
      {
        $lookup: {
          from: "activities",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Activity"] },
                  ],
                },
              },
            },
          ],
          as: "activity",
        },
      },

      // RENTAL
      {
        $lookup: {
          from: "rentals",
          let: {
            id: "$bookingItemId",
            model: "$bookingItemModel",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$id"] },
                    { $eq: ["$$model", "Rental"] },
                  ],
                },
              },
            },
          ],
          as: "rental",
        },
      },

      // MERGE FINAL ITEM
      {
        $addFields: {
          bookingItem: {
            $switch: {
              branches: [
                {
                  case: {
                    $eq: ["$bookingItemModel", "Accommodation"],
                  },
                  then: {
                    $arrayElemAt: ["$accommodation", 0],
                  },
                },
                {
                  case: {
                    $eq: ["$bookingItemModel", "Service"],
                  },
                  then: {
                    $arrayElemAt: ["$service", 0],
                  },
                },
                {
                  case: {
                    $eq: ["$bookingItemModel", "Activity"],
                  },
                  then: {
                    $arrayElemAt: ["$activity", 0],
                  },
                },
                {
                  case: {
                    $eq: ["$bookingItemModel", "Rental"],
                  },
                  then: {
                    $arrayElemAt: ["$rental", 0],
                  },
                },
              ],
              default: null,
            },
          },
        },
      },

      // REMOVE TEMPORARY LOOKUP FIELDS
      {
        $project: {
          accommodation: 0,
          service: 0,
          activity: 0,
          rental: 0,
          customerUser: 0,
        },
      },
    ]);

    // =========================
    // SOCKET.IO EMIT
    // =========================
    const io = req.app.get("socketio");

    const finalBooking =
      detailedBookingArray.length > 0
        ? detailedBookingArray[0]
        : booking.toObject();

    const customerRoom = `user-${booking.customerId}`;

    const payload = {
      message: "Booking status updated",
      data: finalBooking,
    };

    if (io) {
      io.to("admin").emit(
        "booking-status-updated",
        payload
      );

      io.to("receptionist").emit(
        "booking-status-updated",
        payload
      );

      io.to(customerRoom).emit(
        "booking-status-updated",
        payload
      );
    }

    // =========================
    // CUSTOMER NOTIFICATION
    // =========================
    if (updateData.status) {
      const notification = await Notification.create({
        message: `Your booking status has been updated to ${updateData.status}`,
        FileId: finalBooking._id,
        viewers: [
          {
            user: booking.customerId,
            isRead: false,
          },
        ],
      });

      if (io) {
        const notifPayload = {
          _id: notification._id,
          message: notification.message,
          FileId: notification.FileId,
          createdAt: notification.createdAt,
        };

        io.to(customerRoom).emit(
          "newNotification",
          notifPayload
        );
      }
    }

    // =========================
    // SUCCESS RESPONSE
    // =========================
    return res.status(200).json({
      success: true,
      data: finalBooking,
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});



exports.deleteBooking = AsyncErrorHandler(async (req, res) => {
  const booking = await ActionBooking.findById(req.params.id);

  if (!booking) {
    return res.status(404).json({
      success: false,
      message: "Booking not found",
    });
  }

  await booking.deleteOne();

  res.status(200).json({
    success: true,
    message: "Booking deleted successfully",
  });
});


exports.getMyAccomodation = AsyncErrorHandler(async (req, res, next) => {
  const linkId = req.user?.linkId;
  const role = req.user?.role;
  const matchStage = {
    bookingItemModel: "Accommodation",
    status: "CheckIn",
  };

  if (role === "customer") {
    if (!linkId) {
      return res.status(400).json({
        success: false,
        message: "Missing linkId in user token",
      });
    }

    const userLogin = await UserLoginSchema.findOne({
      linkedId: new mongoose.Types.ObjectId(linkId),
    })
      .select("_id")
      .lean();

    if (!userLogin) {
      return res.status(404).json({
        success: false,
        message: "No UserLoginSchema found for this linkedId",
        linkId,
      });
    }

    matchStage.customerId = userLogin._id;
  }

  const accommodationCollection =
    mongoose.model("Accommodation").collection.name;

  const bookings = await ActionBooking.aggregate([
    { $match: matchStage },

    {
      $lookup: {
        from: accommodationCollection,
        localField: "bookingItemId",
        foreignField: "_id",
        as: "accommodation",
      },
    },
    {
      $unwind: {
        path: "$accommodation",
        preserveNullAndEmptyArrays: true,
      },
    },

    {
      $project: {
        _id: 1,
        bookingNumber: 1,
        status: 1,
        setdefault: 1,
        checkIn: 1,
        checkOut: 1,
        expected_stay: 1,

        //  BAGONG FIELDS
        unitPrice: 1,
        isWeekend: 1,
        totalPrice: 1,

        // ✅ BAGO: Possible guests (expected sa pag-book)
        possibleTotalAdult: 1,
        possibleTotalChildren: 1,

        accommodationName: { $ifNull: ["$accommodation.name", "N/A"] },
      },
    },

    { $sort: { created_at: -1 } },
  ]);

  res.status(200).json({
    success: true,
    count: bookings.length,
    role,
    data: bookings,
  });
});

module.exports = exports;