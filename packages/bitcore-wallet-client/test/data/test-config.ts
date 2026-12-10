// Loads from packages/bitcore-wallet-client/.env file
import 'dotenv/config';

const host = process.env.DB_HOST || 'localhost';
const port = process.env.DB_PORT || '27017';
const dbname = 'bwc_test';

const config = {
  mongoDb: {
    uri: `mongodb://${host}:${port}/${dbname}`,
    dbname,
  },
};
 
export default config;
