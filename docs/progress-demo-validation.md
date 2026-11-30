# Progress Demo validation

Validated on 1 December 2026 for Gence's SCRUM-70 and SCRUM-73 work, based on
main commit `6201fe8`. SCRUM Sprint 3 runs from 20 November to 4 December.

## Automated checks

- All 120 API, PostgreSQL and shared-rule tests passed against a fresh temporary
  UTF-8 PostgreSQL database. Each test uses its own database and rolls it back or
  drops it after completion.
- Four added HTTP regression tests cover moderation role boundaries, invalid
  decisions, another customer's access to private comment text, and concurrent
  approve/reject decisions. A conflicting pair returns one success and one 409.
- Existing checks cover delivered-purchase eligibility, rating-only submission,
  one review per delivered purchase, immediate public rating aggregates,
  checkout stock locking, cart merge, invoice snapshots and queued invoice email.

## Browser check

An isolated local frontend and API used a fresh demo database. The Product
Manager signed in, opened Review moderation, approved the pending Aurea Hoop
Earrings comment, and found it under the Approved filter. The product page then
showed that comment with the same public aggregate of 4.7 / 5 and 19 ratings.
The automated tests separately verify rejection, public privacy and unchanged
aggregates for either moderation outcome.

## Remaining team integration checks

- PR #16 carries the catalogue endpoints and SCRUM-67 work. Its latest main
  integration passed 121 tests, the production build and formatting checks.
  It still needs Ceylin's review and merge before those Jira items are Done.
- PR #14 carries the frontend server-cart/account/checkout integration. The
  current main frontend still keeps its cart in localStorage. Repeat guest cart,
  login merge and checkout in the browser after that PR is integrated.
- Invoice storage tests verify the immutable invoice and one queued email per
  checkout. PDF creation and actual email delivery still need end-to-end
  demonstration. A queued database row alone does not verify delivery.
- PR #24 supplies sales-based popularity and separate seeded rating counts.
  Its eight new-database tests pass. Existing demo databases also need a safe
  upgrade path for rating counts before closing the associated bug.
- The reviewer must compare this evidence with the live demo and the course
  requirements before accepting SCRUM-73. These checks support the Sprint 3
  review and do not replace team acceptance of the complete Progress Demo.
