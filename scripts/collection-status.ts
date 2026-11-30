import {
  formatCollectionStatus,
  getCollectionStatus,
} from "../src/operations/index.js";

// Operator status without the /admin UI:
//   pnpm status:collection
console.log(formatCollectionStatus(await getCollectionStatus()));
