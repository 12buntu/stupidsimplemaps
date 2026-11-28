/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerRootComponent } from 'expo';

// Must be imported before registering the app so the background location task
// is defined when the OS relaunches the app to deliver location updates.
import './src/recording/recorder';

import App from './App';

registerRootComponent(App);
