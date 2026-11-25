const express = require("express");
const router = express.Router(); //express router
const Statistical = require("../Controller/statisticalController");
const authController = require("./../Controller/authController");
const upload = require("../middleware/fileUploader");
router
    .route("/")
    .get(
        authController.protect,Statistical.DisplayBookings
    );

router
    .route("/GetDashboardCounts")
    .get(
        authController.protect,Statistical.GetDashboardCounts
    );
    
    


module.exports = router;
