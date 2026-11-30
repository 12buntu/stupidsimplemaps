/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Custom entry: define the background location task before the router starts,
// so it exists when the OS relaunches the app in the background to deliver fixes.
import './src/recording/recorder';
import 'expo-router/entry';
