import { expect } from 'chai';
import { describe } from 'mocha';
import { of } from 'rxjs';
import Util from '../src/util.js';

describe('Util', function () {
  describe('getObservableOutputOrError', function () {
    const getError = async (result: Record<string, any>) => {
      try {
        await Util.getObservableOutputOrError(of(result));
      } catch (error) {
        return error as Error;
      }
      throw new Error('Expected an error');
    };

    it('should return the output of the last result', async function () {
      const observable = of({ status: 'pending' }, { status: 'completed', output: 'done' });
      expect(await Util.getObservableOutputOrError(observable)).to.equal('done');
    });

    it('should throw with the error message and code', async function () {
      const cause = { message: 'denied by user', errorCode: '6985', _tag: 'UserRefused' };
      const error = await getError({ status: 'error', error: cause });
      expect(error.message).to.equal('denied by user (6985)');
      expect(error.cause).to.equal(cause);
    });

    it('should use the error tag when there is no error code', async function () {
      const error = await getError({ status: 'error', error: { message: 'locked', _tag: 'DeviceLocked' } });
      expect(error.message).to.equal('locked (DeviceLocked)');
    });

    it('should throw an unknown error when the error is empty', async function () {
      const error = await getError({ status: 'error' });
      expect(error.message).to.equal('unknown error');
    });
  });
});
