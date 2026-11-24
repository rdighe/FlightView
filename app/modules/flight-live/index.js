// FlightView's widgets and Live Activities (ios/FlightLiveModule.swift). Optional: an app binary built before this module
// existed gets null, so an over-the-air update to such a binary keeps working without them.
import { requireOptionalNativeModule } from 'expo';

export default requireOptionalNativeModule('FlightLive');
