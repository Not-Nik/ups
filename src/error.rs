// ups (c) Nikolas Wipper 2026

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

#[derive(Debug)]
pub struct InternalError;
impl warp::reject::Reject for InternalError {}

#[derive(Debug)]
pub struct BadRequest;
impl warp::reject::Reject for BadRequest {}

#[derive(Debug)]
pub struct AccessDenied;
impl warp::reject::Reject for AccessDenied {}

/// An admin route asked for by anyone but an admin, answered like a route that does
/// not exist. A rejection of its own rather than `warp::reject::not_found()`: that one is
/// replaced by whatever another route rejects the same request with, such as the static
/// files refusing a POST for its method.
#[derive(Debug)]
pub struct NotAdmin;
impl warp::reject::Reject for NotAdmin {}

#[derive(Debug)]
pub struct AccountExists;
impl warp::reject::Reject for AccountExists {}

#[derive(Debug)]
pub struct RateLimited;
impl warp::reject::Reject for RateLimited {}
