import express from 'express';
import { Errors } from '../errors/errordefinitions';
import {
  parseCreateTxV2,
  parseCreateTxV3,
  parseGetTxByHash,
  parseNumberFormatQuery,
  parsePrepareTxRequest,
  parsePublishTxV1,
  parsePublishTxV2,
  parseRejectTx,
  parseSignTxV1,
  parseSignTxV2,
  parseTxHistoryQuery,
  parseTxProposalRef
} from '../validators';
import type * as Types from '../../types/expressapp';

interface RouteContext {
  getServerWithAuth: Types.GetServerWithAuthFn;
  returnError: Types.ReturnErrorFn;
}

export function registerTransactionRoutes(router: express.Router, context: RouteContext) {
  const { getServerWithAuth, returnError } = context;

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
      const parsed = parseNumberFormatQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getPendingTxs(parsed.data, (err, pendings) => {
        if (err) return returnError(err, res, req);
        res.json(pendings);
      });
    });
  });

  router.post('/v1/txproposals/', (req, res) => {
    return returnError(Errors.UPGRADE_NEEDED, res, req);
  });

  router.post('/v2/txproposals/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseCreateTxV2(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.createTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
      });
    });
  });

  router.post('/v3/txproposals/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseCreateTxV3(req.body, req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.createTx(parsed.data, (err, txp) => {
        if (err) return returnError(err, res, req);
        res.json(txp);
      });
    });
  });

  router.post('/v1/txproposals/:id/signatures/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseSignTxV1(req.body, req.params['id']);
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
      const parsed = parseSignTxV2(req.body, req.params['id'], req.query);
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
      const parsed = parsePrepareTxRequest(req.params['id'], req.query);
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
      const parsed = parsePublishTxV1(req.body, req.params['id']);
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
      const parsed = parsePublishTxV2(req.body, req.params['id'], req.query);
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
      const parsed = parseTxProposalRef({ txProposalId: req.params['id'] });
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
      const parsed = parseRejectTx(req.body, req.params['id']);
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
      server.getTxHistory(parsed.data, (err, txs) => {
        if (err) return returnError(err, res, req);
        res.json(txs);
        res.end();
      });
    });
  });
}
