import express from 'express';
import { Errors } from '../errors/errordefinitions';
import {
  parseCreateTx,
  parseGetTxByHash,
  parseNumberFormatQuery,
  parsePrepareTx,
  parsePublishTx,
  parseRejectTx,
  parseSignTx,
  parseTxHistoryQuery,
  parseTxProposalRef
} from '../validators';
import type * as Types from '../../types/expressapp';
import type { GetTxHistoryOpts, NumberFormatQuery } from '../../types/transactions';

interface RouteContext {
  getServerWithAuth: Types.GetServerWithAuthFn;
  returnError: Types.ReturnErrorFn;
}

export function registerTransactionRoutes(router: express.Router, context: RouteContext) {
  const { getServerWithAuth, returnError } = context;

  /** Reads the numberFormat query parameter, sending the error response when it is invalid. */
  const numberFormatOf = (req: express.Request, res: express.Response): NumberFormatQuery | undefined => {
    const parsed = parseNumberFormatQuery(req.query);
    if (!parsed.success) {
      returnError(parsed.error, res, req);
      return;
    }
    return parsed.data;
  };

  router.get('/v1/txproposals/', (req, res) => {
    getServerWithAuth(req, res, server => {
      server.getPendingTxs({ noCashAddr: true }, (err, pendings) => {
        if (err) return returnError(err, res, req);
        res.json(pendings);
      });
    });
  });

  router.get('/v2/txproposals/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const query = numberFormatOf(req, res);
      // Note: numberFormatOf calls `returnError`, so there's nothing left to do here except for early return
      if (!query) return;

      const opts = {
        numberFormat: query.numberFormat
      };

      server.getPendingTxs(opts, (err, pendings) => {
        if (err) return returnError(err, res, req);
        res.json(pendings);
      });
    });
  });

  router.post('/v1/txproposals/', (req, res) => {
    return returnError(Errors.UPGRADE_NEEDED, res, req);
  });

  // Proposal creation rewrites nested request values, e.g. an EVM output's gasLimit and a sendMax
  // amount. The body is parsed JSON, so one structured clone after validation keeps the signed
  // request intact. The service doesn't clone deeply because its other callers pass their own objects.
  router.post('/v2/txproposals/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseCreateTx({ ...req.body, noCashAddr: true, txpVersion: 3 });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.createTx(structuredClone(parsed.data), (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
      });
    });
  });

  router.post('/v3/txproposals/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const query = numberFormatOf(req, res);
      // Note: numberFormatOf calls `returnError`, so there's nothing left to do here except for early return
      if (!query) return;
      const parsed = parseCreateTx({ ...req.body, txpVersion: 3, numberFormat: query.numberFormat });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.createTx(structuredClone(parsed.data), (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
      });
    });
  });

  router.post('/v1/txproposals/:id/signatures/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseSignTx({ ...req.body, txProposalId: req.params['id'], maxTxpVersion: 3 });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.signTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.post('/v2/txproposals/:id/signatures/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const query = numberFormatOf(req, res);
      // Note: numberFormatOf calls `returnError`, so there's nothing left to do here except for early return
      if (!query) return;
      const parsed = parseSignTx({
        ...req.body,
        txProposalId: req.params['id'],
        maxTxpVersion: 3,
        supportBchSchnorr: true,
        numberFormat: query.numberFormat
      });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.signTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.post('/v1/txproposals/:id/prepare/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const query = numberFormatOf(req, res);
      // Note: numberFormatOf calls `returnError`, so there's nothing left to do here except for early return
      if (!query) return;
      const parsed = parsePrepareTx({ ...req.body, txProposalId: req.params['id'], numberFormat: query.numberFormat });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.prepareTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.post('/v1/txproposals/:id/publish/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parsePublishTx({ ...req.body, txProposalId: req.params['id'], noCashAddr: true });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.publishTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.post('/v2/txproposals/:id/publish/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const query = numberFormatOf(req, res);
      // Note: numberFormatOf calls `returnError`, so there's nothing left to do here except for early return
      if (!query) return;
      const parsed = parsePublishTx({ ...req.body, txProposalId: req.params['id'], numberFormat: query.numberFormat });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.publishTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.post('/v1/txproposals/:id/broadcast/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxProposalRef({ ...req.body, txProposalId: req.params['id'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.broadcastTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.post('/v1/txproposals/:id/rejections', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseRejectTx({ ...req.body, txProposalId: req.params['id'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.rejectTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
        res.end();
      });
    });
  });

  router.delete('/v1/txproposals/:id/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxProposalRef({ txProposalId: req.params['id'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.removePendingTx(parsed.data, err => {
        if (err) return returnError(err, res, req);
        res.json({ success: true });
        res.end();
      });
    });
  });

  router.get('/v1/txproposals/:id/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxProposalRef({ txProposalId: req.params['id'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getTx(parsed.data, (err, tx) => {
        if (err) return returnError(err, res, req);
        res.json(tx);
        res.end();
      });
    });
  });

  router.get('/v1/txproposalsbyhash/:id/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseGetTxByHash({ txid: req.params['id'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getTxByHash(parsed.data, (err, tx) => {
        if (err) return returnError(err, res, req);
        res.json(tx);
        res.end();
      });
    });
  });

  router.get('/v1/txhistory/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxHistoryQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      const query = parsed.data;
      const opts: GetTxHistoryOpts = {};
      if (query.skip) opts.skip = +query.skip;
      if (query.limit) opts.limit = +query.limit;
      if (query.reverse === '1') opts.reverse = true;
      if (query.tokenAddress) opts.tokenAddress = query.tokenAddress;
      if (query.multisigContractAddress) {
        opts.multisigContractAddress = query.multisigContractAddress;
      }
      if (query.includeExtendedInfo === '1') opts.includeExtendedInfo = true;

      server.getTxHistory(opts, (err, txs) => {
        if (err) return returnError(err, res, req);
        res.json(txs);
        res.end();
      });
    });
  });
}
