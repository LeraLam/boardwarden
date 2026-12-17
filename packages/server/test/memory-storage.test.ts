import { memoryStorage } from '../src/memory-storage.js';
import { storageContract } from './storage-contract.js';

storageContract('memoryStorage', () => Promise.resolve(memoryStorage()));
