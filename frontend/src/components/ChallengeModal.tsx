import React from 'react';
import Modal from './ui/Modal';

interface ChallengeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (challenge: string) => void;
  title?: string;
}

const ChallengeModal: React.FC<ChallengeModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  title = 'Challenge',
}) => {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      titleId="challenge-modal-title"
      className="challenge-modal"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 id="challenge-modal-title" className="text-lg font-semibold">
          {title}
        </h2>
        <button
          type="button"
          className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
          onClick={onClose}
          aria-label="Close challenge dialog"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const input = form.elements.namedItem('challenge') as HTMLInputElement | null;
          if (input && input.value.trim()) {
            onSubmit(input.value.trim());
          }
        }}
      >
        <label htmlFor="challenge-input" className="sr-only">
          Challenge details
        </label>
        <input
          id="challenge-input"
          name="challenge"
          type="text"
          className="w-full rounded border border-gray-300 bg-white px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
          placeholder="Enter your challenge"
          aria-label="Challenge details"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            className="rounded border border-gray-300 px-4 py-2 text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            Submit
          </button>
        </div>
      </form>
    </Modal>
  );
};

export default ChallengeModal;
